import { Updates } from "./updates";
import {
  EncodingError,
  validRecording,
  type Source,
  type VoiceSender,
} from "./voice";
import { Database } from "bun:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileName } from "./photo";
export { prepare, MAX_BYTES } from "./photo";

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
type Frame = {
  id: string;
  name: string;
  seen: number | null;
  battery: number | null;
  ack: number | null;
  version?: string | null;
};
export class Service {
  db: Database;
  updates: Updates;
  voice?: VoiceSender;
  like?: (source: Source) => Promise<void>;
  private sending = new Set<string>();
  constructor(path = ":memory:") {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new Database(path, { create: true, strict: true });
    this.db.exec(`
      PRAGMA foreign_keys=ON;
      PRAGMA busy_timeout=5000;
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS received(id INTEGER PRIMARY KEY, ts INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS frames(
        name TEXT PRIMARY KEY, digest TEXT UNIQUE NOT NULL, seen INTEGER, battery INTEGER, ack INTEGER
      );
      CREATE TABLE IF NOT EXISTS photos(
        id INTEGER PRIMARY KEY AUTOINCREMENT, content BLOB NOT NULL
      );
      CREATE TABLE IF NOT EXISTS labels(
        frame TEXT PRIMARY KEY REFERENCES frames(name) ON DELETE CASCADE,
        label TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS senders(
        photo INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
        sender TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sources(
        photo INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
        chat INTEGER NOT NULL, message INTEGER NOT NULL
      );
    `);
    this.updates = new Updates(this.db, dirname(path));
  }
  register(name: string) {
    if (this.frames().some((f) => f.name.toLowerCase() === name.toLowerCase()))
      throw Error("Frame name already in use");
    const key = randomBytes(32).toString("hex");
    this.db.run("INSERT INTO frames(name,digest) VALUES(?,?)", [
      name,
      hash(key),
    ]);
    return key;
  }
  rename(id: string, label: string) {
    label = label.trim().replace(/\s+/gu, " ");
    if (
      this.frames().some(
        (f) => f.id !== id && f.name.toLowerCase() === label.toLowerCase(),
      )
    )
      return false;
    if (!label || label.length > 48 || /[\p{Cc}\p{Cf}]/u.test(label))
      return false;
    return (
      this.db.run(
        "INSERT OR REPLACE INTO labels(frame,label) SELECT name,? FROM frames WHERE name=?",
        [label, id],
      ).changes === 1
    );
  }
  frames() {
    return this.db
      .query<Frame, []>(
        "SELECT name AS id,COALESCE(label,name) AS name,seen,battery,ack,json_extract(good,'$.version') AS version FROM frames LEFT JOIN labels ON labels.frame=name LEFT JOIN devices ON devices.frame=name ORDER BY frames.name",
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
  publish(photo: Buffer, source?: Source & { sender?: string }) {
    return this.db.transaction(() => {
      const id = Number(
        this.db.run("INSERT INTO photos(content) VALUES(?)", [photo])
          .lastInsertRowid,
      );
      if (source)
        this.db.run("INSERT INTO sources VALUES (?,?,?)", [
          id,
          source.chatId,
          source.messageId,
        ]);
      const sender = source?.sender?.replace(/\s+/gu, " ").trim();
      if (sender)
        this.db.run("INSERT INTO senders VALUES (?,?)", [
          id,
          Array.from(sender).slice(0, 128).join(""),
        ]);
      this.db.run("DELETE FROM photos WHERE id <= ?", [id - 36]);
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
    if (path.startsWith("/api/frames/"))
      return this.updates.handle(req, path, digest);
    if (
      !digest ||
      !this.db.query("SELECT 1 FROM frames WHERE digest=?").get(digest)
    )
      return reply({ error: "Unauthorized" }, 401);
    if (path === "/api/v1/installed" && req.method === "POST") {
      const body = await req.json().catch(() => null);
      return this.updates.confirm(digest, body?.revision)
        ? reply({ ok: true })
        : reply({ error: "Unknown revision" }, 409);
    }
    const replyPath = path.match(/^\/api\/v1\/photos\/([0-9]+)\/(voice|like)$/);
    if (replyPath && req.method === "POST") {
      const id = Number(replyPath[1]);
      const target = this.db
        .query<Source, [number]>(
          "SELECT chat AS chatId,message AS messageId FROM sources WHERE photo=?",
        )
        .get(id);
      if (!target)
        return reply({ error: "Photo unavailable for replies" }, 404);
      if (replyPath[2] === "like") {
        if (!this.like) return reply({ error: "Likes disabled" }, 503);
        try {
          await this.like(target);
          return reply({ ok: true });
        } catch {
          return reply({ error: "Reaction failed" }, 502);
        }
      }
      if (!this.voice) return reply({ error: "Voice disabled" }, 503);
      const frame = this.db
        .query<{ label: string }, [string]>(
          "SELECT COALESCE(label,name) AS label FROM frames LEFT JOIN labels ON frame=name WHERE digest=?",
        )
        .get(digest);
      if (!frame) return reply({ error: "Unauthorized" }, 401);
      const body = (await req.json().catch(() => null)) as {
        audio?: string;
      } | null;
      if (typeof body?.audio !== "string")
        return reply({ error: "Expected audio" }, 400);
      const wav = Buffer.from(body.audio, "base64");
      if (!validRecording(wav))
        return reply({ error: "Invalid recording" }, 400);
      if (this.sending.has(digest))
        return reply({ error: "Already sending" }, 409);
      this.sending.add(digest);
      try {
        await this.voice(target, frame.label, wav);
        return reply({ ok: true });
      } catch (error) {
        if (error instanceof EncodingError) {
          console.warn("Voice encoding failed");
          return reply({ error: "Audio encoding failed" }, 422);
        }
        // Never log the Telegram error object, which can include private payloads.
        console.warn(
          "Voice delivery failed",
          error instanceof Error ? error.name : "unknown",
        );
        return reply({ error: "Voice delivery failed" }, 502);
      } finally {
        this.sending.delete(digest);
      }
    }
    if (path === "/api/v1/latest" && req.method === "GET") {
      const battery = req.headers.get("x-battery");
      const level =
        battery && /^(100|[0-9]{1,2})$/.test(battery) ? Number(battery) : null;
      this.db.run(
        "UPDATE frames SET seen=?,battery=COALESCE(?,battery) WHERE digest=?",
        [Date.now(), level, digest],
      );
      const photos = this.db
        .query<{ id: number; canReply: number; sender: string | null }, []>(
          "SELECT id, sources.photo IS NOT NULL AS canReply, sender FROM photos LEFT JOIN sources ON sources.photo=id LEFT JOIN senders ON senders.photo=id ORDER BY id DESC LIMIT 36",
        )
        .all()
        .map((row) => ({
          id: row.id,
          name: fileName(row.id),
          canReply: !!row.canReply,
          ...(row.sender ? { sender: row.sender } : {}),
        }));
      return reply({ version: photos[0]?.id ?? null, photos, now: Date.now() });
    }
    const match = path.match(/^\/api\/v1\/photos\/(\d+)(?:\.png)?$/);
    if (match && req.method === "GET") {
      const row = this.db
        .query<{ content: Uint8Array }, [string]>(
          "SELECT content FROM photos WHERE id=?",
        )
        .get(match[1]);
      return row
        ? reply({
            name: fileName(Number(match[1])),
            image: Buffer.from(row.content).toString("base64"),
          })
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
