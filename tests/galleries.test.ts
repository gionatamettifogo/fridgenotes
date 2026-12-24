import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test, expect } from "bun:test";
import { Bot } from "grammy";
import { Service } from "../src/service";
import { configure } from "../src/bot";
import { scene } from "../src/scene";
import sharp from "sharp";
function client(s: Service, name: string) {
  const key = s.register(name);
  const call = (path: string, data?: object) =>
    s.handle(
      new Request("https://example.org/api/v1/" + path, {
        method: data ? "POST" : "GET",
        headers: { authorization: "Bearer " + key },
        body: data && JSON.stringify(data),
      }),
    );
  const ticket = async () => {
    const { challenge } = await (await call("latest")).json();
    return (await (await call("pair", { challenge })).json()).code as string;
  };
  return { call, key, ticket };
}
test("a private chat and two groups have independent galleries, names, acknowledgments and replies", async () => {
  const s = new Service();
  const [a, b, c, d] = ["a", "b", "c", "d"].map((n) => client(s, n));
  for (const [i, frame] of [a, b, c, d].entries()) {
    const code = await frame.ticket();
    expect(code).toMatch(/^\d{6}$/);
    expect(await frame.ticket()).toBe(code);
    const chat = [-10, -10, -20, 10][i];
    expect(s.pairing.claim(chat, 5, code)).toBeTruthy();
    expect(s.pairing.claim(999, 5, code)).toBeNull();
  }
  expect(s.rename("a", "Home", -10)).toBeTrue();
  expect(s.rename("b", "Home", -10)).toBeFalse();
  expect(s.rename("c", "Home", -20)).toBeTrue();
  expect(s.rename("c", "Leak", -10)).toBeFalse();
  expect(s.frames(-10)).toHaveLength(2);
  expect(s.frames(10)).toHaveLength(1);
  const publish = (chatId: number) =>
    s.publish(Buffer.from("test"), { chatId, messageId: 8 });
  const first = publish(-10);
  const other = publish(-20);
  expect([first, other, publish(10)]).toEqual([1, 1, 1]);
  const personal = publish(10);
  expect(personal).toBe(2);
  expect(
    (await (await a.call("latest")).json()).photos.map((p: any) => p.id),
  ).toEqual([first]);
  expect((await b.call("ack", { version: first })).status).toBe(200);
  expect((await a.call("ack", { version: personal })).status).toBe(409);
  for (const id of [personal, personal + 1]) {
    expect((await a.call("photos/" + id + ".png")).status).toBe(404);
    for (const action of ["like", "voice"])
      expect((await b.call("photos/" + id + "/" + action, {})).status).toBe(
        404,
      );
  }
  for (let i = 0; i < 38; i++) {
    publish(-10);
    publish(10);
  }
  expect((await (await a.call("latest")).json()).photos).toHaveLength(36);
  expect((await c.call("photos/" + other)).status).toBe(200);
  expect((await a.call("photos/" + first)).status).toBe(404);
  s.pairing.migrate(-20, -100020);
  expect(s.latest(-100020)).toBe(other);
  expect(publish(-100020)).toBe(2);
  let destination = 0;
  s.like = async (source) => {
    destination = source.chatId;
  };
  expect((await c.call("photos/" + other + "/like", {})).status).toBe(200);
  expect(destination).toBe(-100020);
  expect(s.pairing.unpair(10, "c")).toBeFalse();
  expect(s.pairing.unpair(-100020, "c")).toBeTrue();
  expect((await c.call("photos/" + other)).status).toBe(403);
  expect(s.pairing.claim(10, 9, await c.ticket())).toBeTruthy();
  expect((await c.call("photos/" + other)).status).toBe(404);
  expect(s.frames(10).find((f) => f.id === "c")?.ack).toBeNull();
  s.db.close();
});

test("codes expire, require the current challenge and throttle failed guesses", () => {
  const s = new Service();
  const { key } = client(s, "frame");
  const p = s.pairing;
  const challenge = p.challenge("frame");
  expect(p.issue("frame", key, "bad")).toBeNull();
  const old = p.issue("frame", key, challenge, 1)!;
  expect(p.claim(-3, 4, old, 1800002)).toBeNull();
  const code = p.issue("frame", key, challenge, 1800003)!;
  for (let i = 0; i < 5; i++)
    p.claim(-3, 5, code === "000000" ? "111111" : "000000", 1800004);
  expect(p.claim(-4, 5, code, 1800005)).toBeNull();
  expect(p.claim(-3, 6, code, 1800005)).toBeTruthy();
  p.unpair(-3, "frame");
  expect(p.issue("frame", key, challenge)).toBeNull();
  s.db.close();
});

test("group commands, naming reply and photo work for different members while ordinary text stays quiet", async () => {
  const s = new Service(),
    frame = client(s, "hidden");
  const bot = new Bot("test");
  bot.botInfo = {
    id: 44,
    is_bot: true,
    first_name: "Test",
    username: "test_bot",
  } as typeof bot.botInfo;
  const replies: any[] = [];
  bot.api.config.use(async (_, method, payload) => {
    if (method === "getFile")
      return { ok: true, result: { file_path: "test.png" } } as any;
    replies.push(payload);
    return { ok: true, result: { message_id: 123 } } as any;
  });
  const png = await sharp({
    create: { width: 12, height: 10, channels: 3, background: "red" },
  })
    .png()
    .toBuffer();
  configure(
    bot,
    s,
    () => true,
    Object.assign(async () => new Response(new Uint8Array(png)), {
      preconnect: fetch.preconnect,
    }),
  );
  let n = 1;
  const send = (id: number, text: string, extra: object = {}) =>
    bot.handleUpdate({
      update_id: n++,
      message: {
        date: 1,
        message_id: n,
        chat: { type: "supergroup", title: "Test", id: -55 },
        from: { id, is_bot: false, first_name: "Someone" },
        text,
        ...(text.startsWith("/")
          ? {
              entities: [
                {
                  type: "bot_command",
                  offset: 0,
                  length: text.split(" ")[0].length,
                },
              ],
            }
          : {}),
        ...extra,
      },
    } as any);
  await send(2, "/pair@test_bot " + (await frame.ticket()));
  expect(replies[0].reply_markup.force_reply).toBeTrue();
  await send(3, "Wrong", { reply_to_message: { message_id: 123 } });
  await send(3, "Normal chat");
  expect(replies).toHaveLength(1);
  await send(2, "Living room", { reply_to_message: { message_id: 123 } });
  expect(s.frames(-55)[0].name).toBe("Living room");
  await send(3, "", { photo: [{ file_id: "abc" }] });
  expect(s.latest(-55)).toBe(1);
  expect(replies.at(-1).caption).toContain("1 frame.");
  await send(3, "/unpair Living room");
  expect(s.frames(-55)).toHaveLength(0);
  s.db.close();
});

test("scene removes cached files and private metadata before requesting a code, including orphan photos", () => {
  const files = new Map([
    [
      "scenes/notes/index.json",
      JSON.stringify({
        selected: 8,
        ids: [8],
        liked: [8],
        senders: { 8: "Private" },
      }),
    ],
    ["scenes/notes/00008.png", "photo"],
    ["scenes/notes/00007.png", "orphan"],
    ["scenes/notes/r.wav", "clip"],
  ]);
  let requests = 0,
    broken = true;
  const runtime = {
    readAsset: (p: string) => files.get(p),
    writeAsset: (p: string, v: string) => !!files.set(p, v),
    listAssets: () => [...files.keys()],
    assetExists: (p: string) => files.has(p),
    deleteAsset: (p: string) => !broken && files.delete(p),
    httpRequest: (url: string) => {
      if (url.endsWith("/latest"))
        return {
          status: 200,
          body: JSON.stringify({ challenge: "abc", photos: [] }),
        };
      requests++;
      return {
        status: 200,
        body: JSON.stringify({ code: "009922", bot: "example_bot" }),
      };
    },
  };
  const run = () =>
    new Function(
      "frameos",
      scene("https://example.org", "test").apps.photo.sources[
        "app.ts"
      ].replaceAll("export function", "function") + ";return get({frame:{}})",
    )(runtime);
  expect(run()).toContain("Clear failed");
  expect(requests).toBe(0);
  broken = false;
  expect(run()).toContain("/pair 009922");
  expect(requests).toBe(1);
  expect(files.size).toBe(1);
  expect(JSON.parse(files.get("scenes/notes/index.json")!)).toEqual({
    selected: null,
    ids: [],
  });
});

test("one-time legacy adoption includes unattributed photos and preserves the frame", () => {
  const s = new Service();
  s.register("Old");
  const id = s.publish(Buffer.from("first"), { chatId: 33, messageId: 8 });
  s.publish(Buffer.from("missing"), undefined, 33);
  s.db.run("UPDATE photos SET gallery=NULL");
  s.pairing.adoptLegacy();
  expect(s.frames(33)).toHaveLength(1);
  expect(s.latest(33)).toBe(id + 1);
  expect(() => s.pairing.adoptLegacy()).toThrow();
  s.db.close();
});

test("same-number files, sender metadata, reactions and acknowledgments stay in their own chat", async () => {
  const s = new Service();
  const a = client(s, "one"),
    b = client(s, "two");
  s.pairing.claim(10, 10, await a.ticket());
  s.pairing.claim(-5, 11, await b.ticket());
  const destinations: number[] = [];
  s.like = async ({ messageId }) => {
    destinations.push(messageId);
  };
  for (const [chatId, messageId, frame] of [
    [10, 101, a],
    [-5, 202, b],
  ] as const) {
    const sender = String(messageId);
    expect(s.publish(Buffer.from(sender), { chatId, messageId, sender })).toBe(
      1,
    );
    const manifest = await (await frame.call("latest")).json();
    expect(manifest.photos).toEqual([
      { id: 1, name: "00001.png", sender, canReply: true },
    ]);
    const file = await (await frame.call("photos/00001.png")).json();
    expect(Buffer.from(file.image, "base64").toString()).toBe(sender);
    expect((await frame.call("photos/1/like", {})).status).toBe(200);
    expect((await frame.call("ack", { version: 1 })).status).toBe(200);
  }
  expect(destinations).toEqual([101, 202]);
  expect(s.db.query("SELECT COUNT(DISTINCT id) n FROM photos").get()).toEqual({
    n: 2,
  });
  for (let i = 2; i <= 40; i++)
    expect(s.publish(Buffer.from("photo"), undefined, -5)).toBe(i);
  expect(s.publish(Buffer.from("second"), undefined, 10)).toBe(2);
  expect(s.latest(-5)).toBe(40);
  expect(s.latest(10)).toBe(2);
  s.db.close();
});

test("global numbering migration keeps existing gaps and continues per chat after restart", () => {
  const dir = mkdtempSync(join(tmpdir(), "numbers-"));
  try {
    const path = join(dir, "test.db");
    const old = new Database(path, { create: true });
    old.exec(
      "CREATE TABLE photos(id INTEGER PRIMARY KEY AUTOINCREMENT, content BLOB NOT NULL,gallery INTEGER); INSERT INTO photos VALUES (4,X'01',11),(5,X'02',-12),(8,X'03',11)",
    );
    old.close();
    const migrated = new Service(path);
    expect(migrated.latest(11)).toBe(8);
    expect(migrated.publish(Buffer.from("photo"), undefined, -12)).toBe(6);
    expect(migrated.publish(Buffer.from("photo"), undefined, 11)).toBe(9);
    migrated.db.close();
    const reopened = new Service(path);
    expect(reopened.publish(Buffer.from("next"), undefined, -12)).toBe(7);
    expect(reopened.publish(Buffer.from("new"), undefined, 13)).toBe(1);
    reopened.db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
