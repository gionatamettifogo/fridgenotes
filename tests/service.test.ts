import { test, expect } from "bun:test";
import { prepare, Service } from "../src/service";
import { scene } from "../src/scene";
import sharp from "sharp";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("portrait photos are letterboxed, metadata stripped, invalid inputs rejected", async () => {
  const bytes = await sharp({
    create: { width: 90, height: 160, channels: 3, background: "red" },
  })
    .jpeg()
    .toBuffer();
  const result = sharp(await prepare(bytes));
  expect(await result.metadata()).toMatchObject({
    width: 800,
    height: 480,
    format: "png",
  });
  const pixels = await result.raw().toBuffer();
  expect(pixels[0]).toBe(255);
  expect(pixels[400 * 3]).toBeLessThan(255);
  await expect(prepare(Buffer.from("garbage"))).rejects.toThrow();
});

test("three independent frames, newest wins and old acknowledgments are rejected", async () => {
  const svc = new Service();
  const keys = ["one", "two", "three"].map((name) => svc.register(name));
  const call = (key: string, path = "latest", version?: number) =>
    svc.handle(
      new Request("https://example.org/api/v1/" + path, {
        headers: { authorization: "Bearer " + key, "x-battery": "80" },
        ...(version
          ? { method: "POST", body: JSON.stringify({ version }) }
          : {}),
      }),
    );
  expect((await call("no")).status).toBe(401);
  expect(await (await call(keys[0])).json()).toMatchObject({ version: null });
  const first = svc.publish(Buffer.from("one"));
  const checks = await Promise.all(
    keys.map(async (k) => (await call(k)).json()),
  );
  for (const item of checks) expect(item).toMatchObject({ version: first });
  expect((await call(keys[0], "ack", first)).ok).toBeTrue();
  expect(svc.frames().filter((f) => f.ack === first)).toHaveLength(1);
  svc.publish(Buffer.from("two"));
  const last = svc.publish(Buffer.from("three"));
  expect((await call(keys[1], "photos/" + first)).status).toBe(404);
  expect((await call(keys[1], "ack", first)).status).toBe(409);
  for (const key of keys) await call(key, "ack", last);
  expect(
    svc.frames().every((f) => f.ack === last && f.battery === 80),
  ).toBeTrue();
  svc.db.close();
});

test("generated scene talks to real HTTP server across wake cycles", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fridge-test-"));
  const path = join(dir, "test.db");
  const svc = new Service(path);
  const key = svc.register("home");
  const child = Bun.spawn(["bun", "src/main.ts"], {
    env: {
      ...process.env,
      PORT: "0",
      TELEGRAM_BOT_TOKEN: "",
      DATABASE_PATH: path,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  try {
    const line = await child.stdout.getReader().read();
    const port = Number(
      new TextDecoder().decode(line.value).trim().split(" ").at(-1),
    );
    expect(port).toBeGreaterThan(0);
    const definition = scene("http://127.0.0.1:" + port, key);
    expect(definition.settings.refreshInterval).toBe(21600);
    const code = definition.apps.photo.sources["app.ts"];
    const files = new Map<string, string>();
    let downloads = 0,
      broken = false;
    const runtime = {
      httpRequest(url: string, o: any) {
        if (o.saveBase64Field) {
          downloads++;
          if (broken) return { status: 503 };
        }
        const headers = Object.entries(o.headers).flatMap(([k, v]) => [
          "-H",
          k + ": " + v,
        ]);
        const out = Bun.spawnSync([
          "curl",
          "-fsS",
          "--max-time",
          "2",
          ...headers,
          ...(o.body ? ["-d", o.body] : []),
          url,
        ]);
        if (out.exitCode !== 0) return { status: 0 };
        const body = out.stdout.toString();
        if (o.saveBase64Field)
          files.set(o.saveBase64Field.path, JSON.parse(body).image);
        return { status: 200, body, saved: !!o.saveBase64Field };
      },
      readAsset: (path: string) => files.get(path),
      // FrameOS limits internal filenames including the scene directory and terminator.
      writeAsset: (path: string, text: string) =>
        Buffer.byteLength(`/a/scenes/${definition.id}/${path}`) < 32 &&
        !!files.set(path, text),
      loadAssetImage: (path: string) => files.get(path),
    };
    const wake = () =>
      new Function(
        "frameos",
        code.replaceAll("export function", "function") +
          ";return get({frame:{batteryPercent:57},log:()=>{}})",
      )(runtime);
    expect(wake()).toContain("Waiting");
    const id = svc.publish(Buffer.from("first"));
    const old = wake();
    expect(old).toBe(Buffer.from("first").toString("base64"));
    expect(svc.frames()[0]).toMatchObject({ ack: id, battery: 57 });
    expect(wake()).toBe(old);
    expect(downloads).toBe(1);
    const latest = svc.publish(Buffer.from("next"));
    broken = true;
    expect(wake()).toBe(old);
    expect(svc.frames()[0].ack).toBe(id);
    broken = false;
    expect(wake()).not.toBe(old);
    expect(svc.frames()[0].ack).toBe(latest);
  } finally {
    child.kill();
    await child.exited;
    svc.db.close();
    rmSync(dir, { recursive: true });
  }
});

import { Bot } from "grammy";
import { configure } from "../src/bot";

test("Telegram only publishes authorized private messages and reports pending devices", async () => {
  const service = new Service();
  for (const name of ["Home", "Grandparents", "Kitchen"])
    service.register(name);
  const bytes = await sharp({
    create: { width: 40, height: 30, channels: 4, background: "transparent" },
  })
    .png()
    .toBuffer();
  const bot = new Bot("test");
  const replies: string[] = [];
  const from = { id: 10, is_bot: false, first_name: "Sender" };
  bot.botInfo = {
    ...from,
    is_bot: true,
    id: 99,
    username: "example_test_bot",
    can_join_groups: false,
    can_read_all_group_messages: false,
    supports_inline_queries: false,
  } as typeof bot.botInfo;
  bot.api.config.use(async (_prev, method, payload) => {
    if (method === "getFile")
      return {
        ok: true,
        result: {
          file_id: "abc",
          file_unique_id: "abc",
          file_path: "test.png",
        },
      } as any;
    if (method === "sendMessage" && "text" in payload)
      replies.push(payload.text ?? "");
    return { ok: true, result: true } as any;
  });
  configure(
    bot,
    service,
    (id) => id === 10,
    Object.assign(async () => new Response(new Uint8Array(bytes)), {
      preconnect: fetch.preconnect,
    }),
  );
  const base = {
    date: 123,
    message_id: 12,
    chat: { type: "private" as const, id: 10, first_name: "Sender" },
    from,
  };
  const photo = [
    { file_id: "abc", file_unique_id: "abc", width: 40, height: 30 },
  ];
  await bot.handleUpdate({
    update_id: 1,
    message: { ...base, from: { ...from, id: 11 }, photo },
  });
  expect(service.latest()).toBeNull();
  await bot.handleUpdate({ update_id: 2, message: { ...base, photo } });
  expect(service.latest()).toBe(1);
  expect(replies[0]).toContain("3 frames");
  await bot.handleUpdate({
    update_id: 3,
    message: {
      ...base,
      text: "/status",
      entities: [{ type: "bot_command", offset: 0, length: 7 }],
    },
  });
  expect(replies[1]).toContain("Grandparents · Pending");
  service.db.close();
});

import { accessPolicy } from "../src/access";
import { writeFileSync } from "node:fs";
test("blank ID setting allows private users and edits apply live", () => {
  const dir = mkdtempSync(join(tmpdir(), "access-"));
  const file = join(dir, ".env");
  try {
    writeFileSync(file, "TELEGRAM_ALLOWED_USER_IDS=\n");
    const allowed = accessPolicy(file);
    expect(allowed(1)).toBeTrue();
    writeFileSync(file, "TELEGRAM_ALLOWED_USER_IDS=2, 3\n");
    expect(allowed(1)).toBeFalse();
    expect(allowed(3)).toBeTrue();
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("disconnected first boot offers Wi-Fi and offline tap opens frame settings", () => {
  const code = scene("https://example.org", "test").apps.photo.sources[
    "app.ts"
  ];
  const events: unknown[] = [];
  const runtime = { dispatch: (...args: unknown[]) => events.push(args) };
  const app = { frame: { wifiRssi: null }, log: () => {} };
  const page = new Function(
    "frameos",
    "app",
    code.replaceAll("export function", "function") +
      ";onEvent(app);return get(app)",
  )(runtime, app);
  expect(page).toContain("Connect to Wi-Fi");
  expect(events).toEqual([["sceneSettings", { page: "frame" }]]);
});

import { router, hookPath } from "../src/webhook";
test("webhook checks Telegram secret and serializes duplicate deliveries", async () => {
  const service = new Service();
  let calls = 0;
  const handle = router(
    service,
    {
      handleUpdate: async () => {
        calls++;
      },
    } as unknown as Bot,
    "abc",
  );
  const post = (key: string) =>
    handle(
      new Request("https://example.org" + hookPath, {
        method: "POST",
        headers: { "X-Telegram-Bot-Api-Secret-Token": key },
        body: JSON.stringify({ update_id: 123 }),
      }),
    );
  expect((await post("bad")).status).toBe(403);
  expect(calls).toBe(0);
  await Promise.all([post("abc"), post("abc")]);
  expect(calls).toBe(1);
  service.db.close();
});
