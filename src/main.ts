import { router, hookPath } from "./webhook";
import { accessPolicy } from "./access";
import { Bot } from "grammy";
import { configure, commands } from "./bot";
import { Service } from "./service";

const token = process.env.TELEGRAM_BOT_TOKEN;
const allowed = accessPolicy();
const service = new Service(
  process.env.DATABASE_PATH || "./data/fridgenotes.db",
);
const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
const bot = token ? configure(new Bot(token), service, allowed) : undefined;
if (
  secret &&
  (!bot ||
    !/^https:\/\/[a-z0-9.-]+$/.test(process.env.PUBLIC_BASE_URL ?? "") ||
    !/^[a-zA-Z0-9_-]{32,256}$/.test(secret))
)
  throw Error("Check webhook credentials and HTTPS origin");
if (bot) {
  try {
    await bot.init();
    if (bot.botInfo.username) service.botName = bot.botInfo.username;
    await bot.api.setMyCommands(commands);
  } catch {
    console.warn("Could not initialize Telegram command menu");
  }
}
const server = Bun.serve({
  port: Number(process.env.PORT || 3000),
  hostname: "0.0.0.0",
  maxRequestBodySize: 1024 * 1024,
  idleTimeout: 90,
  fetch: router(service, bot, secret),
});
console.log("Frame API listening on port", server.port);
if (!bot)
  console.warn(
    "Telegram disabled. Set TELEGRAM_BOT_TOKEN in .env and restart.",
  );
else if (secret) {
  try {
    await bot.init();
    await bot.api.setWebhook(process.env.PUBLIC_BASE_URL + hookPath, {
      secret_token: secret,
      max_connections: 1,
      allowed_updates: ["message", "my_chat_member", "callback_query"],
    });
    console.log("Telegram webhook registered");
  } catch {
    console.error("Could not register Telegram webhook");
    process.exit(1);
  }
} else {
  bot
    .start({
      allowed_updates: ["message", "my_chat_member", "callback_query"],
      onStart: (me) => console.log("Polling @" + me.username),
    })
    .catch(() => {
      console.error(
        "Telegram polling stopped. Check token and bot configuration.",
      );
      process.exit(1);
    });
}
