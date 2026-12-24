import { siteResponse } from "./site";
import { timingSafeEqual } from "node:crypto";
import type { Bot } from "grammy";
import type { Service } from "./service";

export const hookPath = "/telegram/webhook";
export function router(service: Service, bot?: Bot, secret?: string) {
  let pending = Promise.resolve();
  return async (req: Request) => {
    const path = new URL(req.url).pathname;
    if (path === "/healthz" && req.method === "GET") return new Response("ok");
    const page = siteResponse(path, req.method);
    if (page) return page;
    if (path !== hookPath) return service.handle(req);
    if (!bot || !secret || req.method !== "POST")
      return new Response(null, { status: 404 });
    const provided = Buffer.from(
      req.headers.get("X-Telegram-Bot-Api-Secret-Token") ?? "",
    );
    const expected = Buffer.from(secret);
    if (
      provided.length !== expected.length ||
      !timingSafeEqual(provided, expected)
    )
      return new Response(null, { status: 403 });
    const update = (await req.json().catch(() => null)) as
      Parameters<Bot["handleUpdate"]>[0] | null;
    if (!update || !Number.isSafeInteger(update.update_id))
      return new Response(null, { status: 400 });
    const delivery = pending.then(async () => {
      if (
        service.db
          .query("SELECT 1 FROM received WHERE id=?")
          .get(update.update_id)
      )
        return;
      await bot.handleUpdate(update);
      service.db.run("INSERT INTO received VALUES (?,?)", [
        update.update_id,
        Date.now(),
      ]);
      service.db.run("DELETE FROM received WHERE ts<?", [
        Date.now() - 2 * 86400000,
      ]);
    });
    pending = delivery.catch(() => {});
    try {
      await delivery;
      return new Response("ok");
    } catch {
      return new Response(null, { status: 503 });
    }
  };
}
