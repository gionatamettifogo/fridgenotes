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
  bot.command("whoami", (ctx) => ctx.reply(String(ctx.from?.id)));
  bot.use(async (ctx, next) => {
    if (ctx.chat?.type === "private" && ctx.from && allowed(ctx.from.id))
      await next();
  });
  bot.command("rename", (ctx) => {
    const [id, ...words] = ctx.match.trim().split(/\s+/);
    const label = words.join(" ");
    if (!service.rename(id, label))
      return ctx.reply(
        "Use /rename ID New name (up to 48 characters). Find the ID in /frames.",
      );
    return ctx.reply("Renamed " + id + " to " + label + ".");
  });
  bot.command("start", (ctx) =>
    ctx.reply(
      "Send a JPEG, PNG or Telegram photo to all frames. /frames shows check-ins. /status shows delivery. Use /rename ID New name to rename a frame.",
    ),
  );
  bot.command(["frames", "status"], async (ctx) => {
    const id = service.latest();
    const rows = service
      .frames()
      .map((f) =>
        [
          f.name === f.id ? f.name : f.name + " (" + f.id + ")",
          !id ? "Waiting" : f.ack === id ? "Loaded" : "Pending",
          f.seen ? new Date(f.seen).toISOString() : "Never checked in",
          f.battery === null ? "" : f.battery + "%",
        ]
          .filter(Boolean)
          .join(" · "),
      );
    await ctx.reply(
      [id ? "Latest photo #" + id : "No photo yet", ...rows].join("\n"),
    );
  });
  bot.on("message", async (ctx) => {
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
      });
    } catch {
      return ctx.reply(
        "Could not publish that image. Try a JPEG or PNG up to 10 MiB and 32 megapixels.",
      );
    }
    const next = new Date((Math.floor(Date.now() / 21600000) + 1) * 21600000);
    const caption = `Photo #${id} published for ${service.frames().length} frames. Next check at ${next.toISOString().slice(11, 16)} UTC. /status for delivery.`;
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
