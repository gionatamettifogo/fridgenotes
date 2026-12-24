import { Bot } from "grammy";
import { MAX_BYTES, prepare, Service } from "./service";

export function configure(
  bot: Bot,
  service: Service,
  allowed: (id: number) => boolean,
  download: typeof fetch = fetch,
) {
  bot.command("whoami", (ctx) => ctx.reply(String(ctx.from?.id)));
  bot.use(async (ctx, next) => {
    if (ctx.chat?.type === "private" && ctx.from && allowed(ctx.from.id))
      await next();
  });
  bot.command("start", (ctx) =>
    ctx.reply(
      "Send a JPEG, PNG or Telegram photo to all frames. /frames shows check-ins. /status shows delivery.",
    ),
  );
  bot.command(["frames", "status"], async (ctx) => {
    const id = service.latest();
    const rows = service
      .frames()
      .map((f) =>
        [
          f.name,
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
    try {
      const { file_path } = await ctx.api.getFile(file.file_id);
      if (!file_path) throw Error();
      const res = await download(
        "https://api.telegram.org/file/bot" + bot.token + "/" + file_path,
        { signal: AbortSignal.timeout(30000) },
      );
      if (!res.ok || Number(res.headers.get("content-length")) > MAX_BYTES)
        throw Error();
      id = service.publish(await prepare(Buffer.from(await res.arrayBuffer())));
    } catch {
      return ctx.reply(
        "Could not publish that image. Try a JPEG or PNG up to 10 MiB and 32 megapixels.",
      );
    }
    const next = new Date((Math.floor(Date.now() / 21600000) + 1) * 21600000);
    await ctx.reply(
      `Photo #${id} published for ${service.frames().length} frames. Next check at ${next.toISOString().slice(11, 16)} UTC. /status for delivery.`,
    );
  });
  bot.catch(() => console.error("Telegram update failed"));
  return bot;
}
