import { test, expect } from "bun:test";
import { Bot } from "grammy";
import jsQR from "jsqr";
import sharp from "sharp";
import { Service } from "../src/service";
import { scene } from "../src/scene";
import { configure } from "../src/bot";

async function setup() {
  const s = new Service();
  const key = s.register("One");
  const challenge = s.pairing.challenge("One");
  const start = Date.now();
  const data = s.pairing.screen("One", key, challenge, "example_bot", start)!;
  const sleeps: number[] = [];
  const runtime = {
    listAssets: () => [],
    assetExists: () => false,
    readAsset: () => null,
    writeAsset: () => true,
    httpRequest: (url: string) => ({
      status: 200,
      body: JSON.stringify(
        url.endsWith("/latest") ? { challenge, photos: [] } : data,
      ),
    }),
    setNextSleep: (seconds: number) => sleeps.push(seconds),
  };
  const code = scene("https://example.org", key).apps.photo.sources["app.ts"];
  const svg = new Function(
    "frameos",
    code.replaceAll("export function", "function") +
      ";return get({frame:{batteryPercent:10}})",
  )(runtime);
  const pixels = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer();
  const link = jsQR(new Uint8ClampedArray(pixels), 480, 800)?.data;
  expect(link).toMatch(
    /^https:\/\/t\.me\/example_bot\?start=pair_[a-zA-Z0-9_-]{22}$/,
  );
  expect(sleeps).toEqual([10]);
  expect(svg).toContain("/pair " + data.code);
  const token = link!.split("pair_")[1];
  const bot = new Bot("test");
  bot.botInfo = {
    id: 999,
    first_name: "Test",
    is_bot: true,
    username: "example_bot",
  } as typeof bot.botInfo;
  const messages: any[] = [];
  let missing = false;
  bot.api.config.use(async (_, method, payload: any) => {
    if (method === "sendMessage" && payload.chat_id === -2 && missing)
      throw Error("not in group");
    messages.push({ method, ...payload });
    return { ok: true, result: { message_id: 123 } } as any;
  });
  configure(bot, s, () => true);
  let seq = 1;
  const send = (chat: number, content: any, actor = 10) => {
    const from = { id: actor, is_bot: false, first_name: "Example" };
    const base = {
      date: 1,
      message_id: seq,
      chat: { type: chat < 0 ? "supergroup" : "private", id: chat },
    };
    const update =
      typeof content === "string"
        ? {
            message: {
              ...base,
              from,
              text: content,
              entities: [
                {
                  type: "bot_command",
                  offset: 0,
                  length: content.split(" ")[0].length,
                },
              ],
            },
          }
        : content.button
          ? {
              callback_query: {
                id: "q" + seq,
                chat_instance: "1",
                data: content.button,
                from,
                message: { ...base, from: bot.botInfo },
              },
            }
          : { message: { ...base, from, chat_shared: content } };
    return bot.handleUpdate({ update_id: seq++, ...update } as any);
  };
  const menu = async () => {
    await send(10, "/start pair_" + token);
    return messages.at(-1).reply_markup.inline_keyboard;
  };
  const pick = async (absent: boolean) => {
    const rows = await menu();
    await send(10, { button: rows[1][0].callback_data });
    const options = messages.at(-1).reply_markup.keyboard[0][0].request_chat;
    expect(options.chat_is_channel).toBeFalse();
    missing = absent;
    await send(10, {
      request_id: options.request_id,
      chat_id: -2,
      title: "Family",
    });
    missing = false;
  };
  return { s, send, menu, pick, messages, token, data, challenge, key, start };
}
test("a scannable frame image leads to private confirmation, naming and single use", async () => {
  const { s, menu, send, messages, token, data } = await setup();
  const rows = await menu();
  await send(10, { button: rows[0][0].callback_data });
  expect(s.frames(10)).toHaveLength(0);
  const button =
    messages.at(-1).reply_markup.inline_keyboard[0][0].callback_data;
  await send(10, { button });
  expect(s.frames(10)).toHaveLength(1);
  expect(messages.at(-1).reply_markup.force_reply).toBeTrue();
  expect(s.pairing.claim(-5, 11, data.code)).toBeNull();
  expect(s.pairing.scan(token, 12)).toBeNull();
  s.db.close();
});
for (const absent of [false, true])
  test(
    "group QR requires confirmation in the selected group by the scanning user, invite=" +
      absent,
    async () => {
      const { s, pick, messages, send } = await setup();
      await pick(absent);
      if (absent) {
        const link = messages.at(-1).reply_markup.inline_keyboard[0][0].url;
        const command = "/start@example_bot " + link.split("startgroup=")[1];
        await send(-4, command);
        expect(messages.at(-1).text).toContain("different group");
        await send(-2, command);
      }
      const group = messages.find(
        (m) => m.chat_id === -2 && m.reply_markup?.inline_keyboard,
      );
      const button = group.reply_markup.inline_keyboard[0][0].callback_data;
      await send(-2, { button }, 20);
      await send(-4, { button });
      expect(s.frames(-2)).toHaveLength(0);
      await send(-2, { button });
      expect(s.frames(-2)).toHaveLength(1);
      expect(s.frames(10)).toHaveLength(0);
      s.db.close();
    },
  );
test("cancel, short code, expiry and renewal invalidate pending requests", async () => {
  const { s, token, data, challenge, key, start, menu, send } = await setup();
  const rows = await menu();
  await send(10, { button: rows[2][0].callback_data });
  expect(
    s.pairing.session(rows[2][0].callback_data.split(":")[1], 10),
  ).toBeNull();
  const scan = s.pairing.scan(token, 10)!;
  expect(
    s.pairing.screen("One", key, challenge, "example_bot", start + 1799999)
      ?.poll,
  ).toBeTrue();
  expect(s.pairing.session(scan, 10, start + 1799999)).toBeTruthy();
  expect(s.pairing.expired("One", start + 1800000)).toBeTrue();
  expect(s.pairing.session(scan, 10, start + 1800000)).toBeNull();
  const next = s.pairing.screen(
    "One",
    key,
    challenge,
    "example_bot",
    start + 1800001,
  )!;
  expect(next.qr).not.toEqual(data.qr);
  expect(s.pairing.scan(token, 10)).toBeNull();
  expect(s.pairing.session(scan, 10)).toBeNull();
  expect(s.pairing.claim(10, 10, next.code)).toBeTruthy();
  s.db.close();
});
