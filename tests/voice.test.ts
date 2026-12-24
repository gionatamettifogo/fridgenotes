import { test, expect } from "bun:test";
import { Bot } from "grammy";
import { Service } from "../src/service";
import { configure } from "../src/bot";
import { scene } from "../src/scene";
import { encodeVoice } from "../src/voice";

function testAudio(seconds: number) {
  const tone = Bun.spawnSync([
    "ffmpeg",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=16000:duration=" + seconds,
    "-c:a",
    "adpcm_ima_wav",
    "-block_size",
    "512",
    "-f",
    "wav",
    "pipe:1",
  ]);
  expect(tone.exitCode).toBe(0);
  return Buffer.from(tone.stdout);
}

test("a full minute fits the frame upload and converts to Ogg Opus", async () => {
  const wav = testAudio(60);
  expect(JSON.stringify({ audio: wav.toString("base64") }).length).toBeLessThan(
    1024 * 1024,
  );
  const ogg = await encodeVoice(wav);
  expect(ogg.toString("ascii", 0, 4)).toBe("OggS");
  expect(ogg.includes("OpusHead")).toBeTrue();
});

test("rename and reply to a previous photo use server metadata, never client-supplied chat or frame", async () => {
  const svc = new Service();
  const key = svc.register("Kitchen", 4321);
  const old = svc.publish(Buffer.from("legacy"), undefined, 4321);
  const id = svc.publish(Buffer.from("mine"), { chatId: 4321, messageId: 20 });
  svc.publish(Buffer.from("other"), { chatId: 9999, messageId: 21 });
  const bot = new Bot("test");
  bot.botInfo = {
    id: 99,
    username: "example_test_bot",
    is_bot: true,
    first_name: "Bot",
  } as typeof bot.botInfo;
  const messages: unknown[] = [];
  bot.api.config.use(async (_prev, method, payload) => {
    if (method === "sendVoice") messages.push(payload);
    return { ok: true, result: true } as any;
  });
  configure(bot, svc, () => true);
  await bot.handleUpdate({
    update_id: 300,
    message: {
      date: 123,
      message_id: 7,
      from: { id: 5, is_bot: false, first_name: "Test" },
      chat: { id: 4321, type: "private", first_name: "Test" },
      text: "/rename Kitchen Family room",
      entities: [{ type: "bot_command", offset: 0, length: 7 }],
    },
  });
  expect(svc.frames()[0]).toMatchObject({ name: "Family room", id: "Kitchen" });
  expect(svc.rename("missing", "Elsewhere")).toBeFalse();
  const call = (path: string, body?: object, token = key) =>
    svc.handle(
      new Request("https://example.org/api/v1/" + path, {
        method: body ? "POST" : "GET",
        headers: { authorization: "Bearer " + token },
        body: JSON.stringify(body),
      }),
    );
  const latest = await (await call("latest")).text();
  expect(latest).not.toContain("4321");
  expect(JSON.parse(latest).photos.map((p: any) => p.canReply)).toEqual([
    true,
    false,
  ]);
  const route = "photos/" + id + "/voice";
  const body = {
    audio: testAudio(1).toString("base64"),
    frame: "Fake",
    chatId: 4444,
  };
  expect((await call(route, body, "wrong")).status).toBe(401);
  expect((await call("photos/" + old + "/voice", body)).status).toBe(404);
  expect((await call(route, { audio: "broken" })).status).toBe(400);
  expect((await call(route, body)).status).toBe(200);
  expect(messages).toHaveLength(1);
  expect(messages[0]).toMatchObject({
    chat_id: 4321,
    caption: "🎙️ Voice message from Family room",
    reply_parameters: { message_id: 20, allow_sending_without_reply: false },
  });
  for (let n = 0; n < 36; n++)
    svc.publish(Buffer.from("another"), undefined, 4321);
  expect((await call(route, body)).status).toBe(404);
  svc.db.close();
});

test("short press starts, tap cancels, second press sends the selected photo once", () => {
  const app = scene("https://example.org", "test").apps.photo;
  expect(app.permissions).toContain("microphone");
  let records = 0,
    stops = 0;
  const index = { ids: [5, 4, 3], selected: 4, replyIds: [4, 5] };
  const posts: string[] = [];
  const deleted: string[] = [];
  const runtime = {
    readAsset: () => JSON.stringify(index),
    loadAssetImage: () => "cached",
    record: (key: string, options: any) => {
      records++;
      expect(options.maxSeconds).toBe(60);
      return { id: 1, state: "recording" };
    },
    stopRecord: () => {
      stops++;
      return { id: 1, state: "done", time: 5, bytes: 40000 };
    },
    setNextSleep: () => {},
    deleteAsset: (path: string) => deleted.push(path),
    httpRequest: (url: string, options: any) => {
      posts.push(url);
      expect(options.bodyAsset.path).toBe("scenes/notes/r.wav");
      return { status: 200 };
    },
  };
  const { get, onEvent } = new Function(
    "frameos",
    app.sources["app.ts"].replaceAll("export function", "function") +
      ";return {get,onEvent}",
  )(runtime);
  const ctx = { frame: {}, log: () => {} };
  const button = () =>
    onEvent(ctx, {
      event: "button",
      payload: { label: "AI", action: "press" },
    });
  expect(button()).toBeTrue();
  expect(get(ctx)).toContain("Recording");
  expect(
    onEvent(ctx, { event: "swipe", payload: { direction: "right" } }),
  ).toBeFalse();
  onEvent(ctx, { event: "tap" });
  expect(get(ctx)).toBe("cached");
  expect(posts).toHaveLength(0);
  button();
  get(ctx);
  index.selected = 5;
  button();
  expect(get(ctx)).toContain("Reply sent");
  expect(posts).toEqual(["https://example.org/api/v1/photos/4/voice"]);
  expect(deleted.at(-1)).toBe("scenes/notes/r.wav");
  expect(stops).toBe(2);
  index.selected = 3;
  button();
  expect(get(ctx)).toContain("No reply address");
  expect(records).toBe(2);
});

test("failed replies explain where delivery stopped and clean up the temporary file", () => {
  for (const [status, expected] of [
    [400, "Invalid recording"],
    [422, "Audio encoding failed"],
    [502, "Telegram send failed"],
    [0, "Upload not confirmed"],
  ] as const) {
    const events: string[] = [];
    const runtime = {
      readAsset: () => JSON.stringify({ ids: [2], selected: 2, replyIds: [2] }),
      deleteAsset: () => events.push("deleted"),
      record: () => ({ id: 1, state: "recording" }),
      stopRecord: () => ({ state: "done", time: 5, bytes: 40000 }),
      setNextSleep: () => {},
      httpRequest: () => {
        events.push("upload");
        if (!status) throw Error("offline");
        return { status };
      },
    };
    const code = scene("https://example.org", "test").apps.photo.sources[
      "app.ts"
    ];
    const { onEvent, get } = new Function(
      "frameos",
      code.replaceAll("export function", "function") + ";return {onEvent,get}",
    )(runtime);
    const ctx = { frame: {}, log: () => {} };
    const press = () =>
      onEvent(ctx, {
        event: "button",
        payload: { label: "AI", action: "press" },
      });
    press();
    get(ctx);
    press();
    expect(get(ctx)).toContain(expected);
    expect(events).toEqual(["deleted", "upload", "deleted"]);
  }
});
