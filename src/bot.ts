import { frameSummary, renameFrame } from "./frames";
import { telegramVoice } from "./voice";
import { fileName } from "./photo";
import { Bot, InputFile } from "grammy";
import { MAX_BYTES, prepare, Service } from "./service";

export function configure(
  bot: Bot,
  service: Service,
  allowed: (id: number) => boolean,
  download: typeof fetch = fetch,
) {
  service.voice = telegramVoice(bot);
  service.like = async ({ chatId, messageId }) => {
    await bot.api.setMessageReaction(chatId, messageId, [
      { type: "emoji", emoji: "❤" },
    ]);
  };
  bot.command("whoami", (ctx) => ctx.reply(String(ctx.from?.id)));
  bot.use(async (ctx, next) => {
    if (ctx.chat?.type === "private" && ctx.from && allowed(ctx.from.id))
      await next();
  });
  bot.command("rename", (ctx) => ctx.reply(renameFrame(service, ctx.match)));
  bot.command("start", (ctx) =>
    ctx.reply(
      "Send a JPEG, PNG or Telegram photo to all frames. Use /frames to check battery levels and delivery. To change a name, try /rename Kitchen Family room.",
    ),
  );
  bot.command("frames", (ctx) =>
    ctx.reply(frameSummary(service.frames(), service.latest()), {
      parse_mode: "HTML",
    }),
  );
  bot.on("message", async (ctx) => {
    if (ctx.message.text?.startsWith("/"))
      return ctx.reply(
        "Use /frames to check photo delivery or /start for help.",
      );
    const file = ctx.message.photo?.at(-1) ?? ctx.message.document;
    if (!file || (file.file_size ?? 0) > MAX_BYTES)
      return ctx.reply("Send a JPEG or PNG up to 10 MiB.");
    let id: number;
    let photo: Buffer;
    try {
      const { file_path } = await ctx.api.getFile(file.file_id);
      if (!file_path) throw Error();
      const res = await download(
        "https://api.telegram.org/file/bot" + bot.token + "/" + file_path,
        { signal: AbortSignal.timeout(30000) },
      );
      if (!res.ok || Number(res.headers.get("content-length")) > MAX_BYTES)
        throw Error();
      photo = await prepare(Buffer.from(await res.arrayBuffer()));
      id = service.publish(photo, {
        chatId: ctx.chat.id,
        messageId: ctx.message.message_id,
        sender: [ctx.from?.first_name, ctx.from?.last_name]
          .filter(Boolean)
          .join(" "),
      });
    } catch {
      return ctx.reply(
        "Could not publish that image. Try a JPEG or PNG up to 10 MiB and 32 megapixels.",
      );
    }
    const next = new Date((Math.floor(Date.now() / 21600000) + 1) * 21600000);
    const caption = `Photo #${id} published for ${service.frames().length} frames. Next check at ${next.toISOString().slice(11, 16)} UTC. /frames for delivery.`;
    const reply_parameters = {
      message_id: ctx.message.message_id,
      allow_sending_without_reply: true,
    };
    try {
      await ctx.replyWithPhoto(new InputFile(photo, fileName(id)), {
        caption,
        reply_parameters,
      });
    } catch {
      await ctx.reply(caption, { reply_parameters });
    }
  });
  bot.catch(() => console.error("Telegram update failed"));
  return bot;
}
