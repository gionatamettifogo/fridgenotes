import { qrPairing } from "./qr";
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
  bot.on("my_chat_member", (ctx) => {
    if (["left", "kicked"].includes(ctx.myChatMember.new_chat_member.status)) {
      for (const frame of service.frames(ctx.chat.id))
        service.pairing.unpair(ctx.chat.id, frame.id);
    }
  });
  bot.on("message:migrate_to_chat_id", (ctx) =>
    service.pairing.migrate(ctx.chat.id, ctx.message.migrate_to_chat_id),
  );
  bot.on("message:migrate_from_chat_id", (ctx) =>
    service.pairing.migrate(ctx.message.migrate_from_chat_id, ctx.chat.id),
  );
  bot.use(async (ctx, next) => {
    if (
      ctx.chat &&
      ["private", "group", "supergroup"].includes(ctx.chat.type) &&
      ctx.from &&
      !ctx.from.is_bot &&
      !ctx.message?.sender_chat
    )
      await next();
  });
  bot.command("whoami", (ctx) => ctx.reply(String(ctx.from?.id)));
  bot.use(async (ctx, next) => {
    if (ctx.from && allowed(ctx.from.id)) await next();
  });
  qrPairing(bot, service);
  bot.command(["start", "help"], (ctx) =>
    ctx.reply(
      "Scan the QR code on a frame and tap Start to connect it. This chat has its own gallery of 36 photos. Everyone here can send photos and manage its frames. Voice replies and hearts return here.\n\n" +
        "/pair 123456 — use the code on a frame\n/frames — check delivery\n/rename Kitchen Family room\n/unpair Kitchen — disconnect and clear on next sync\n\n" +
        "Send a photo, JPEG or PNG. In groups with Telegram privacy mode enabled, reply to this message with a photo.",
    ),
  );
  bot.command("pair", async (ctx) => {
    const args = ctx.match.trim().match(/^(\d{3})\s?(\d{3})(?:\s+(.+))?$/u);
    if (!args)
      return ctx.reply(
        "Use /pair 123456 with the code shown on the frame. You can also add a name after the code.",
      );
    const actor = ctx.from!.id,
      chat = ctx.chat.id;
    const result = service.pairing.claim(chat, actor, args[1] + args[2]);
    if (!result)
      return ctx.reply(
        "Code unavailable or too many tries. Tap the frame to check its code. After repeated attempts wait 15 minutes.",
      );
    if (args[3] && service.rename(result.frame, args[3], chat))
      return ctx.reply(
        "Connected " +
          args[3] +
          ". The frame will sync automatically, or tap to refresh.",
      );
    const prompt = await ctx.reply(
      "Connected as " +
        result.label +
        ". The frame will sync automatically, or tap to refresh. Reply to this message with a unique name, or use /rename later.",
      {
        reply_parameters: {
          message_id: ctx.message!.message_id,
          allow_sending_without_reply: true,
        },
        reply_markup: { force_reply: true, selective: true },
      },
    );
    if (service.frames(chat).some((f) => f.id === result.frame))
      service.pairing.prompt(chat, actor, prompt.message_id, result.frame);
  });
  bot.command("unpair", (ctx) => {
    const chat = ctx.chat.id;
    const frame = service
      .frames(chat)
      .find((f) => f.name.toLowerCase() === ctx.match.trim().toLowerCase());
    if (!frame || !service.pairing.unpair(chat, frame.id))
      return ctx.reply("Use /unpair followed by a name from /frames.");
    return ctx.reply(
      "Disconnected " +
        frame.name +
        ". Tap the frame while online to clear its gallery. Wait for a pairing code before handing it over.",
    );
  });
  bot.command("rename", (ctx) =>
    ctx.reply(renameFrame(service, ctx.match, ctx.chat.id)),
  );
  bot.command("frames", (ctx) =>
    ctx.reply(
      frameSummary(service.frames(ctx.chat.id), service.latest(ctx.chat.id)),
      {
        parse_mode: "HTML",
      },
    ),
  );
  bot.on("message", async (ctx) => {
    const chat = ctx.chat.id;
    const message = ctx.message;
    if (
      message.text &&
      message.reply_to_message &&
      !message.text.startsWith("/")
    ) {
      const frame = service.pairing.prompted(
        chat,
        ctx.from.id,
        message.reply_to_message.message_id,
      );
      if (frame) {
        if (!service.rename(frame, message.text, chat))
          return ctx.reply(
            "Choose a unique name up to 48 characters. Reply to the original prompt again.",
          );
        service.db.run("DELETE FROM prompts WHERE frame=?", [frame]);
        return ctx.reply("Frame named " + message.text.trim() + ".");
      }
    }
    const file = message.photo?.at(-1) ?? message.document;
    if (
      !file ||
      (message.document &&
        !["image/png", "image/jpeg"].includes(message.document.mime_type ?? ""))
    ) {
      if (ctx.chat.type !== "private") return;
      return ctx.reply("Use /help or send a JPEG or PNG up to 10 MiB.");
    }
    if ((file.file_size ?? 0) > MAX_BYTES)
      return ctx.reply("Send a JPEG or PNG up to 10 MiB.");
    if (!service.frames(chat).length)
      return ctx.reply(
        "Connect a frame first with /pair and the code on its screen.",
      );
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
      if (!service.frames(chat).length) return;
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
    const count = service.frames(chat).length;
    const caption = `Photo #${id} published for ${count} frame${count === 1 ? "" : "s"}. Next check at ${next.toISOString().slice(11, 16)} UTC. /frames for delivery.`;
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

export const commands = [
  { command: "frames", description: "Show frames and delivery in this chat" },
  { command: "pair", description: "Connect a frame using its six-digit code" },
  { command: "rename", description: "Rename a frame in this chat" },
  {
    command: "unpair",
    description: "Disconnect a frame and clear its cache on sync",
  },
  { command: "help", description: "Show instructions" },
  { command: "whoami", description: "Show your Telegram user ID" },
  { command: "start", description: "Get started with Fridge Notes" },
];
