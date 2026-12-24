import { Bot, InlineKeyboard, Keyboard } from "grammy";
import type { Service } from "./service";

const expired =
  "That pairing request is no longer available. Tap the frame and scan again.";
const confirmButtons = (id: string) =>
  new InlineKeyboard()
    .text("Connect frame", "confirm:" + id)
    .text("Cancel", "cancel:" + id);

export function qrPairing(bot: Bot, service: Service) {
  const pairing = service.pairing;
  bot.command("start", async (ctx, next) => {
    const match = ctx.match.match(/^(pair|join)_([a-zA-Z0-9_-]+)$/);
    if (!match) return next();
    const [, kind, token] = match;
    const actor = ctx.from!.id;
    if (kind === "pair") {
      if (ctx.chat.type !== "private") return;
      const id = pairing.scan(token, actor);
      if (!id) return ctx.reply(expired);
      return ctx.reply(
        "Connect this frame\n\nWhich gallery should it display?",
        {
          reply_markup: new InlineKeyboard()
            .text("My private chat", "private:" + id)
            .row()
            .text("A Telegram group", "group:" + id)
            .row()
            .text("Cancel", "cancel:" + id),
        },
      );
    }
    if (ctx.chat.type !== "group" && ctx.chat.type !== "supergroup") return;
    const scan = pairing.session(token, actor);
    if (!scan) return ctx.reply(expired);
    if (scan.destination !== ctx.chat.id)
      return ctx.reply(
        "This is a different group. Choose the original group or scan again.",
      );
    return ctx.reply(
      "Connect this frame to this group? All members can publish to it and see replies.",
      { reply_markup: confirmButtons(scan.id) },
    );
  });
  bot.callbackQuery(
    /^(private|group|confirm|cancel):([a-f0-9]{32})$/,
    async (ctx) => {
      const [, action, id] = ctx.match;
      const actor = ctx.from.id,
        chat = ctx.chat!;
      const scan = pairing.session(id, actor);
      const dm = chat.type === "private" && chat.id === actor;
      if (!scan || (!dm && chat.id !== scan.destination)) {
        return ctx.answerCallbackQuery({
          text: "Only the person who scanned an active code can continue.",
          show_alert: true,
        });
      }
      await ctx.answerCallbackQuery().catch(() => {});
      if (action === "cancel") {
        pairing.cancel(id, actor);
        return ctx.editMessageText("Pairing cancelled.").catch(() => {});
      }
      if (action === "confirm") {
        const result = pairing.confirm(id, actor, chat.id);
        if (!result) return ctx.reply(expired);
        const count = service.frames(chat.id).length;
        await ctx
          .editMessageText(
            result.label +
              " joined this gallery. " +
              count +
              " frame" +
              (count === 1 ? "" : "s") +
              " connected.",
          )
          .catch(() => {});
        const prompt = await ctx.reply(
          "What would you like to name " +
            result.label +
            "? Reply here, or use /rename later. The frame checks automatically for 30 minutes after the code appears. Tap it to sync sooner.",
          { reply_markup: { force_reply: true } },
        );
        if (service.frames(chat.id).some((f) => f.id === result.frame))
          pairing.prompt(chat.id, actor, prompt.message_id, result.frame);
        return;
      }
      if (!dm || scan.destination !== null) return;
      if (action === "private") {
        if (pairing.select(id, actor, chat.id))
          return ctx.editMessageText(
            "Connect this frame to your private gallery?",
            { reply_markup: confirmButtons(id) },
          );
        return;
      }
      await ctx.editMessageText(
        "Choose a group below. If you need a new group, create it in Telegram first.",
        { reply_markup: new InlineKeyboard().text("Cancel", "cancel:" + id) },
      );
      return ctx.reply(
        "Select the group whose photos should appear on this frame.",
        {
          reply_markup: new Keyboard()
            .requestChat("Choose group", scan.picker, {
              chat_is_channel: false,
              request_title: true,
            })
            .resized()
            .oneTime(),
        },
      );
    },
  );
  bot.on("message:chat_shared", async (ctx) => {
    if (ctx.chat.type !== "private") return;
    const actor = ctx.from.id;
    const { request_id, chat_id, title } = ctx.message.chat_shared;
    const scan = pairing.session(request_id, actor);
    if (chat_id >= 0 || !scan || !pairing.select(scan.id, actor, chat_id))
      return ctx.reply(expired, { reply_markup: { remove_keyboard: true } });
    const name = title || "your group";
    await ctx.reply("Selected " + name + ".", {
      reply_markup: { remove_keyboard: true },
    });
    try {
      await ctx.api.sendMessage(
        chat_id,
        "Connect this frame to this group? All members can publish to it and see replies. Only the person who scanned can confirm.",
        { reply_markup: confirmButtons(scan.id) },
      );
    } catch {
      return ctx.reply(
        "I couldn’t post in " +
          name +
          ". Add me to that same group and allow messages, then confirm there.",
        {
          reply_markup: new InlineKeyboard()
            .url(
              "Add bot to group",
              "https://t.me/" + ctx.me.username + "?startgroup=join_" + scan.id,
            )
            .row()
            .text("Cancel", "cancel:" + scan.id),
        },
      );
    }
    return ctx.reply("Open " + name + " and confirm the pairing there.", {
      reply_markup: new InlineKeyboard().text("Cancel", "cancel:" + scan.id),
    });
  });
}
