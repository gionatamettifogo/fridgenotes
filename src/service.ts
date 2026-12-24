import { Pairing } from "./pairing";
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
  pairing: Pairing;
  botName = "fridgenotes_bot";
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
    this.pairing = new Pairing(this.db);
    // Existing frame caches and acknowledgments already use the original IDs.
    this.db
      .transaction(() => {
        if (
          !this.db
            .query(
              "SELECT 1 FROM pragma_table_info('photos') WHERE name='number'",
            )
            .get()
        ) {
          this.db.exec(
            "ALTER TABLE photos ADD COLUMN number INTEGER CHECK(number>0); UPDATE photos SET number=id;",
          );
        }
        this.db.exec(
          "CREATE UNIQUE INDEX IF NOT EXISTS gallery_number ON photos(gallery,number)",
        );
      })
      .immediate();
    this.updates = new Updates(this.db, dirname(path));
  }
  register(name: string, gallery: number | null = null) {
    if (this.frames().some((f) => f.id.toLowerCase() === name.toLowerCase()))
      throw Error("Frame name already in use");
    const key = randomBytes(32).toString("hex");
    this.db.run("INSERT INTO frames(name,digest,gallery) VALUES(?,?,?)", [
      name,
      hash(key),
      gallery,
    ]);
    return key;
  }
  rename(id: string, label: string, chat?: number) {
    const owner = this.db
      .query<{ gallery: number | null }, [string]>(
        "SELECT gallery FROM frames WHERE name=?",
      )
      .get(id);
    if (!owner || (chat !== undefined && owner.gallery !== chat)) return false;
    label = label.trim().replace(/\s+/gu, " ");
    if (
      this.frames(owner.gallery).some(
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
  frames(chat?: number | null) {
    return this.db
      .query<Frame, [number, number | null]>(
        "SELECT name AS id,COALESCE(label,name) AS name,seen,battery,ack,json_extract(good,'$.version') AS version FROM frames LEFT JOIN labels ON labels.frame=name LEFT JOIN devices ON devices.frame=name WHERE ? OR gallery IS ? ORDER BY frames.name",
      )
      .all(Number(chat === undefined), chat ?? null);
  }
  latest(chat?: number) {
    return (
      this.db
        .query<{ id: number }, [number, number]>(
          "SELECT number AS id FROM photos WHERE ? OR gallery=? ORDER BY id DESC LIMIT 1",
        )
        .get(Number(chat === undefined), chat ?? 0)?.id ?? null
    );
  }
  publish(
    photo: Buffer,
    source?: Source & { sender?: string },
    gallery = source?.chatId ?? 0,
  ) {
    if (source && gallery !== source.chatId) throw Error("Chat mismatch");
    return this.db.transaction(() => {
      // Eviction always keeps the latest photo. Allocate inside the insert so
      // concurrent writers cannot both read the same previous number.
      const { id, number } = this.db
        .query<{ id: number; number: number }, [Buffer, number, number]>(
          `INSERT INTO photos(content,gallery,number)
        VALUES(?,?,(SELECT COALESCE(MAX(number),0)+1 FROM photos WHERE gallery=?))
        RETURNING id,number`,
        )
        .get(photo, gallery, gallery)!;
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
      this.db.run(
        "DELETE FROM photos WHERE id IN (SELECT id FROM photos WHERE gallery=? ORDER BY id DESC LIMIT -1 OFFSET 36)",
        [gallery],
      );
      return number;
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
    const device =
      digest &&
      this.db
        .query<{ name: string; gallery: number | null }, [string]>(
          "SELECT name,gallery FROM frames WHERE digest=?",
        )
        .get(digest);
    if (!digest || !device || !key)
      return reply({ error: "Unauthorized" }, 401);
    const gallery = device.gallery;
    if (path === "/api/v1/pair" && req.method === "POST") {
      const body = await req.json().catch(() => null);
      if (body?.pollOnly === true && this.pairing.expired(device.name))
        return reply({ expired: true });
      const screen = this.pairing.screen(
        device.name,
        key,
        body?.challenge,
        this.botName,
      );
      return screen
        ? reply(screen)
        : reply({ error: "Check pairing status" }, 409);
    }
    if (gallery === null && path === "/api/v1/latest" && req.method === "GET")
      return reply({
        photos: [],
        version: null,
        challenge: this.pairing.challenge(device.name),
      });
    if (path === "/api/v1/installed" && req.method === "POST") {
      const body = await req.json().catch(() => null);
      return this.updates.confirm(digest, body?.revision)
        ? reply({ ok: true })
        : reply({ error: "Unknown revision" }, 409);
    }
    if (gallery === null) return reply({ error: "Unpaired" }, 403);
    const replyPath = path.match(/^\/api\/v1\/photos\/([0-9]+)\/(voice|like)$/);
    if (replyPath && req.method === "POST") {
      const id = Number(replyPath[1]);
      const target = this.db
        .query<Source, [number, number, number]>(
          "SELECT chat AS chatId,message AS messageId FROM sources JOIN photos ON photo=id WHERE number=? AND gallery=? AND chat=?",
        )
        .get(id, gallery, gallery);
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
      if (
        !this.db
          .query("SELECT 1 FROM frames WHERE digest=? AND gallery=?")
          .get(digest, gallery)
      )
        return reply({ error: "Unpaired" }, 403);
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
        .query<
          { id: number; canReply: number; sender: string | null },
          [number]
        >(
          "SELECT photos.number AS id, sources.photo IS NOT NULL AS canReply, sender FROM photos LEFT JOIN sources ON sources.photo=photos.id LEFT JOIN senders ON senders.photo=photos.id WHERE gallery=? ORDER BY photos.number DESC LIMIT 36",
        )
        .all(gallery)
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
        .query<{ content: Uint8Array }, [string, number]>(
          "SELECT content FROM photos WHERE number=? AND gallery=?",
        )
        .get(match[1], gallery);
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
      if (!id || id !== this.latest(gallery))
        return reply({ error: "Invalid or superseded version" }, 409);
      this.db.run("UPDATE frames SET ack=? WHERE digest=? AND gallery=?", [
        id,
        digest,
        gallery,
      ]);
      return reply({ ok: true });
    }
    return reply({ error: "Unknown route" }, 404);
  };
}
