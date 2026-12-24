import { test, expect } from "bun:test";
import { prepare, Service } from "../src/service";
import { scene } from "../src/scene";
import sharp from "sharp";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("portrait photos fill the panel, metadata stripped, invalid inputs rejected", async () => {
  const bytes = await sharp({
    create: { width: 90, height: 160, channels: 3, background: "red" },
  })
    .jpeg()
    .toBuffer();
  const result = sharp(await prepare(bytes));
  expect(await result.metadata()).toMatchObject({
    width: 480,
    height: 800,
    format: "png",
  });
  const pixels = await result.raw().toBuffer();
  expect([...new Set(pixels)].sort()).toEqual([0, 255]);
  expect(pixels.subarray(0, 480).includes(0)).toBeTrue();
  await expect(prepare(Buffer.from("garbage"))).rejects.toThrow();
});

test("three independent frames, newest wins and old acknowledgments are rejected", async () => {
  const svc = new Service();
  const keys = ["one", "two", "three"].map((name) => svc.register(name, 0));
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
  expect((await call(keys[1], "photos/" + first)).status).toBe(200);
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
  const key = svc.register("home", 71);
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
      setNextSleep: (seconds: number) => expect(seconds).toBe(10),
      listAssets: () => [...files.keys()],
      assetExists: (path: string) => files.has(path),
      deleteAsset: (path: string) => files.delete(path),
      // FrameOS limits internal filenames including the scene directory and terminator.
      writeAsset: (path: string, text: string) =>
        Buffer.byteLength(`/a/${path}`) < 32 && !!files.set(path, text),
      loadAssetImage: (path: string) => files.get(path),
    };
    const wake = () =>
      new Function(
        "frameos",
        code.replaceAll("export function", "function") +
          ";return get({frame:{batteryPercent:57},log:()=>{}})",
      )(runtime);
    expect(wake()).toContain("Waiting");
    const id = svc.publish(Buffer.from("first"), {
      chatId: 71,
      messageId: 8,
      sender: "Sender 🌻",
    });
    const index = () => JSON.parse(files.get("scenes/notes/index.json")!);
    const old = wake();
    expect(old).toBe(Buffer.from("first").toString("base64"));
    expect(svc.frames()[0]).toMatchObject({ ack: id, battery: 57 });
    expect(wake()).toBe(old);
    expect(downloads).toBe(1);
    expect(index().senders).toEqual({ 1: "Sender 🌻" });
    expect(JSON.stringify(index())).not.toContain("chatId");
    svc.publish(Buffer.from("two"), undefined, 71);
    svc.publish(Buffer.from("three"), undefined, 71);
    const latest = svc.publish(Buffer.from("next"), undefined, 71);
    broken = true;
    expect(wake()).toBe(old);
    expect(svc.frames()[0].ack).toBe(id);
    broken = false;
    expect(wake()).not.toBe(old);
    expect(svc.frames()[0].ack).toBe(latest);
    expect(definition.apps.photo.events).toContain("button");
    const navigate = (context: object) =>
      new Function(
        "frameos",
        "context",
        code.replaceAll("export function", "function") +
          ";const app={frame:{},log:()=>{}};return onEvent(app,context)?get(app):null",
      )(runtime, context);
    const swipe = (direction: string) =>
      navigate({ event: "swipe", payload: { direction } });
    const press = (label: string, action = "press") =>
      navigate({ event: "button", payload: { label, action } });
    const tap = (x: number) =>
      navigate({ event: "tap", payload: { x, y: 400 } });
    expect(tap(479)).toBeNull();
    expect(tap(159)).toBe(Buffer.from("three").toString("base64"));
    expect(tap(160)).toBe(Buffer.from("three").toString("base64"));
    expect(tap(319)).toBe(Buffer.from("three").toString("base64"));
    expect(tap(320)).toBe(Buffer.from("next").toString("base64"));
    expect(press("DOWN")).toBeNull();
    expect(press("UP", "longPress")).toBeNull();
    expect(press("DOWN+UP", "longPress")).toBeNull();
    expect(press("AI", "longPress")).toBeNull();
    expect(press("UP")).toBe(Buffer.from("three").toString("base64"));
    expect(press("DOWN")).toBe(Buffer.from("next").toString("base64"));
    expect([...files.keys()].filter((k) => k.endsWith(".png")).sort()).toEqual([
      "scenes/notes/00001.png",
      "scenes/notes/00002.png",
      "scenes/notes/00003.png",
      "scenes/notes/00004.png",
    ]);
    expect(swipe("right")).toBe(Buffer.from("three").toString("base64"));
    expect(swipe("right")).toBe(Buffer.from("two").toString("base64"));
    expect(swipe("left")).toBe(Buffer.from("three").toString("base64"));
    expect(wake()).toBe(Buffer.from("three").toString("base64"));
    for (let i = 5; i <= 40; i++)
      svc.publish(Buffer.from(String(i)), undefined, 71);
    expect(wake()).toBe(Buffer.from("40").toString("base64"));
    expect(files.has("scenes/notes/00004.png")).toBeFalse();
    expect(files.has("scenes/notes/00005.png")).toBeTrue();
    expect(files.size).toBe(37);
    expect(index().senders).toEqual({});
    expect(svc.db.query("SELECT COUNT(*) AS n FROM senders").get()).toEqual({
      n: 0,
    });
    expect(svc.db.query("select count(*) n from photos").get()).toEqual({
      n: 36,
    });
    // Transfer the same scene through the HTTP API, keeping its credentials.
    expect(svc.pairing.unpair(71, "home")).toBeTrue();
    const screen = wake();
    expect(screen).toContain("Connect this frame");
    expect(files.size).toBe(1);
    expect(index()).toEqual({ selected: null, ids: [] });
    const pairingCode = screen.match(/\/pair (\d{6})/)[1];
    expect(svc.pairing.claim(-99, 3, pairingCode)).toBeTruthy();
    expect(wake()).toContain("Waiting");
    const fresh = svc.publish(Buffer.from("new chat"), {
      chatId: -99,
      messageId: 8,
    });
    expect(wake()).toBe(Buffer.from("new chat").toString("base64"));
    expect(index().ids).toEqual([fresh]);
    expect(svc.frames(-99)[0].ack).toBe(fresh);
    expect(svc.frames(71)).toHaveLength(0);
    expect(svc.latest(71)).toBe(40);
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
    service.register(name, 10);
  const bytes = await sharp({
    create: { width: 40, height: 30, channels: 4, background: "transparent" },
  })
    .png()
    .toBuffer();
  const bot = new Bot("test");
  const replies: string[] = [];
  let replyTo: number | undefined;
  const from = {
    id: 10,
    is_bot: false,
    first_name: "Sender",
    last_name: "Example",
    username: "unused",
  };
  bot.botInfo = {
    first_name: from.first_name,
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
    if (
      method === "sendPhoto" &&
      "reply_parameters" in payload &&
      "caption" in payload
    ) {
      replyTo = payload.reply_parameters?.message_id;
      replies.push(payload.caption ?? "");
    }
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
  expect(replyTo).toBe(12);
  expect(
    service.db.query("SELECT sender FROM senders WHERE photo=1").get(),
  ).toEqual({ sender: "Sender Example" });
  await bot.handleUpdate({
    update_id: 3,
    message: {
      ...base,
      text: "/frames",
      entities: [{ type: "bot_command", offset: 0, length: 7 }],
    },
  });
  expect(replies[0]).toContain("/frames for delivery");
  expect(replies[1]).toContain(
    "<b>Grandparents</b>\nNever checked in\n🕐 Waiting for photo #1",
  );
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

import { frameSummary, renameFrame } from "../src/frames";
test("friendly delivery and rename use only display names", () => {
  const svc = new Service();
  svc.register("Kitchen");
  svc.register("Family");
  expect(renameFrame(svc, "Kitchen Family room")).toBe(
    "Renamed Kitchen to Family room.",
  );
  expect(renameFrame(svc, "Family room Sunroom")).toContain("More than one");
  expect(renameFrame(svc, '"Family room" A & B')).toContain("to A & B.");
  expect(renameFrame(svc, "A & B FAMILY")).toContain("unique");
  expect(renameFrame(svc, "Kitchen Other")).toContain("Check the current name");
  const frames = svc.frames();
  const f = frames.find((f) => f.id === "Kitchen")!;
  Object.assign(f, { battery: 98, seen: 100000, ack: 5 });
  const summary = frameSummary(frames, 5, 820000);
  expect(summary).toContain(
    "<b>A &amp; B</b>\n🔋 98% · Updated 12 minutes ago\n✅ Latest photo received (#5)",
  );
  expect(summary).not.toContain("Kitchen");
  expect(summary).toContain("🕐 Waiting for photo #5");
  expect(renameFrame(svc, "a & b Studio")).toBe("Renamed A & B to Studio.");
  expect(svc.frames().find((f) => f.id === "Kitchen")?.name).toBe("Studio");
  svc.db.close();
});

test("low battery overlays offline photos and notices only at 0–15%", () => {
  const source = scene("https://example.org", "test").apps.photo.sources[
    "app.ts"
  ];
  const photo = { id: 1 };
  let cached = true;
  const draws: string[] = [];
  const runtime = {
    readAsset: () => JSON.stringify({ ids: [1], selected: 1 }),
    loadAssetImage: () => (cached ? photo : null),
    httpRequest: () => ({ status: 503 }),
    draw: (image: unknown, svg: string) => {
      expect(image).toBe(photo);
      draws.push(svg);
    },
  };
  const get = new Function(
    "frameos",
    source.replaceAll("export function", "function") + ";return get",
  )(runtime);
  for (const batteryPercent of [
    16,
    100,
    undefined,
    null,
    -1,
    NaN,
    15.1,
    15,
    0,
  ]) {
    expect(get({ frame: { batteryPercent }, log: () => {} })).toBe(photo);
  }
  expect(draws).toHaveLength(2);
  expect(draws[0]).toContain("translate(192 619.5) scale(4)");
  expect(draws[0]).toContain('fill="white" stroke="black"');
  expect(draws[0].match(/<rect/g)).toHaveLength(1);
  expect(draws[0]).toContain('d="M22 14v-4"');
  cached = false;
  expect(get({ frame: { batteryPercent: 15 }, log: () => {} })).toContain(
    draws[0],
  );
  expect(get({ frame: { batteryPercent: 16 }, log: () => {} })).not.toContain(
    draws[0],
  );
});

test("bottom center likes the displayed photo using only its stored Telegram destination", async () => {
  const svc = new Service();
  const key = svc.register("Room", 13);
  const id = svc.publish(Buffer.from("first"), { chatId: 13, messageId: 77 });
  svc.publish(Buffer.from("newer"), { chatId: 14, messageId: 78 });
  const bot = new Bot("test");
  const calls: unknown[] = [];
  bot.api.config.use(async (_, method, payload) => {
    calls.push({ method, payload });
    return { ok: true, result: true } as any;
  });
  configure(bot, svc, () => true);
  const code = scene("https://example.org", key).apps.photo.sources["app.ts"];
  const requests: string[] = [];
  let index = JSON.stringify({ selected: id, ids: [2, 1], replyIds: [1, 2] });
  const draws: string[] = [];
  const runtime = {
    readAsset: () => index,
    writeAsset: (_path: string, data: string) => {
      index = data;
      return true;
    },
    loadAssetImage: (path: string) => ({ path }),
    draw: (_image: unknown, svg: string) => draws.push(svg),
    httpRequest: (url: string) => {
      requests.push(url);
      return { status: 200 };
    },
    setNextSleep: () => {},
  };
  const tap = (x: number, y: number, batteryPercent = 80) =>
    new Function(
      "frameos",
      "x",
      "y",
      "batteryPercent",
      code.replaceAll("export function", "function") +
        ';const app={frame:{batteryPercent}};onEvent(app,{event:"tap",payload:{x,y}});return get(app);',
    )(runtime, x, y, batteryPercent);
  expect(tap(240, 640)).toEqual({ path: "scenes/notes/00001.png" });
  expect(draws[0]).toContain('fill="white" stroke="black"');
  expect(draws[0]).not.toContain("<rect");
  tap(400, 400);
  expect(draws).toHaveLength(1);
  tap(80, 400);
  expect(draws[1]).toBe(draws[0]);
  tap(240, 700, 15);
  expect(draws[2]).not.toContain(draws[0]);
  expect(draws[2]).toContain('d="M22 14v-4"');
  tap(400, 400, 16);
  tap(80, 400, 16);
  expect(draws[3]).toBe(draws[0]);
  expect(JSON.parse(index).liked).toEqual([1]);
  expect(requests).toEqual(
    Array(2).fill("https://example.org/api/v1/photos/1/like"),
  );
  const call = (token: string) =>
    svc.handle(
      new Request(requests[0], {
        method: "POST",
        headers: { Authorization: "Bearer " + token },
        body: JSON.stringify({ chatId: 14, messageId: 78 }),
      }),
    );
  expect((await call("invalid")).status).toBe(401);
  expect((await call(key)).status).toBe(200);
  expect(calls).toEqual([
    {
      method: "setMessageReaction",
      payload: {
        chat_id: 13,
        message_id: 77,
        reaction: [{ type: "emoji", emoji: "❤" }],
      },
    },
  ]);
  svc.db.close();
});

test("only named website files are public and only for GET and HEAD", async () => {
  const service = new Service();
  const handle = router(service);
  const get = (path: string, method = "GET") =>
    handle(new Request("https://example.org" + path, { method }));
  const home = await get("/?preview");
  expect(home.headers.get("content-type")).toContain("text/html");
  const markup = await home.text();
  expect(markup).toContain("family.webp");
  expect(markup).toContain('href="README.html#pair-your-frame"');
  expect(markup).toContain('href="AGENTS.html">AGENTS.md</a>');
  for (const [path, type] of [
    ["/style.css", "text/css"],
    ["/family.webp", "image/webp"],
    ["/docs/diy.html", "text/html"],
  ]) {
    const res = await get(path);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain(type);
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(0);
  }
  expect(await (await get("/", "HEAD")).text()).toBe("");
  for (const path of [
    "/api/v1/latest",
    "/.env",
    "/data/fridgenotes.db",
    "/docs/../src/main.ts",
    "/docs/server.md",
  ]) {
    expect((await get(path)).status).toBe(401);
  }
  expect((await get("/", "POST")).status).toBe(401);
  service.db.close();
});
