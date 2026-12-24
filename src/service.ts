import { Database } from "bun:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import sharp from "sharp";

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export const MAX_BYTES = 10 * 1024 * 1024;

export async function prepare(bytes: Buffer) {
  if (bytes.length > MAX_BYTES) throw Error("Image too large");
  const input = sharp(bytes, {
    limitInputPixels: 32_000_000,
    failOn: "warning",
  });
  const meta = await input.metadata();
  if (!["jpeg", "png"].includes(meta.format ?? "") || (meta.pages ?? 1) > 1)
    throw Error("Expected JPEG or PNG");
  return input
    .rotate()
    .flatten({ background: "white" })
    .resize(800, 480, { fit: "contain", background: "white" })
    .greyscale()
    .png()
    .toBuffer();
}

type Frame = {
  name: string;
  seen: number | null;
  battery: number | null;
  ack: number | null;
};
export class Service {
  db: Database;
  constructor(path = ":memory:") {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new Database(path, { create: true, strict: true });
    this.db.exec(`
      PRAGMA busy_timeout=5000;
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS received(id INTEGER PRIMARY KEY, ts INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS frames(
        name TEXT PRIMARY KEY, digest TEXT UNIQUE NOT NULL, seen INTEGER, battery INTEGER, ack INTEGER
      );
      CREATE TABLE IF NOT EXISTS photos(
        id INTEGER PRIMARY KEY AUTOINCREMENT, content BLOB NOT NULL
      );
    `);
  }
  register(name: string) {
    const key = randomBytes(32).toString("hex");
    this.db.run("INSERT INTO frames(name,digest) VALUES(?,?)", [
      name,
      hash(key),
    ]);
    return key;
  }
  frames() {
    return this.db
      .query<Frame, []>(
        "SELECT name,seen,battery,ack FROM frames ORDER BY name",
      )
      .all();
  }
  latest() {
    return (
      this.db
        .query<{ id: number }, []>(
          "SELECT id FROM photos ORDER BY id DESC LIMIT 1",
        )
        .get()?.id ?? null
    );
  }
  publish(photo: Buffer) {
    return this.db.transaction(() => {
      const id = Number(
        this.db.run("INSERT INTO photos(content) VALUES(?)", [photo])
          .lastInsertRowid,
      );
      this.db.run("DELETE FROM photos WHERE id < ?", [id]);
      return id;
    })();
  }
  handle = async (req: Request) => {
    const path = new URL(req.url).pathname;
    const reply = (data: unknown, status = 200) =>
      Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
    const key = req.headers
      .get("authorization")
      ?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
    const digest = key && hash(key);
    if (
      !digest ||
      !this.db.query("SELECT 1 FROM frames WHERE digest=?").get(digest)
    )
      return reply({ error: "Unauthorized" }, 401);
    if (path === "/api/v1/latest" && req.method === "GET") {
      const battery = req.headers.get("x-battery");
      const level =
        battery && /^(100|[0-9]{1,2})$/.test(battery) ? Number(battery) : null;
      this.db.run(
        "UPDATE frames SET seen=?,battery=COALESCE(?,battery) WHERE digest=?",
        [Date.now(), level, digest],
      );
      return reply({ version: this.latest(), now: Date.now() });
    }
    const match = path.match(/^\/api\/v1\/photos\/(\d+)$/);
    if (match && req.method === "GET") {
      const row = this.db
        .query<{ content: Uint8Array }, [string]>(
          "SELECT content FROM photos WHERE id=?",
        )
        .get(match[1]);
      return row
        ? reply({ image: Buffer.from(row.content).toString("base64") })
        : reply({ error: "Outdated" }, 404);
    }
    if (path === "/api/v1/ack" && req.method === "POST") {
      const body = (await req.json().catch(() => null)) as {
        version?: number;
      } | null;
      const id = body?.version;
      if (!id || id !== this.latest())
        return reply({ error: "Invalid or superseded version" }, 409);
      this.db.run("UPDATE frames SET ack=? WHERE digest=?", [id, digest]);
      return reply({ ok: true });
    }
    return reply({ error: "Unknown route" }, 404);
  };
}
