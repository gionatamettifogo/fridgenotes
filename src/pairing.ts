import type { Database } from "bun:sqlite";
import { createHash, createHmac, randomBytes } from "node:crypto";

const lifetime = 15 * 60 * 1000;
const nonce = () => randomBytes(16).toString("hex");
const hash = (code: string) => createHash("sha256").update(code).digest("hex");
const digits = (key: string, salt: string) =>
  String(
    createHmac("sha256", key).update(salt).digest().readUInt32BE() % 1000000,
  ).padStart(6, "0");
type Ticket = { salt: string; expires: number };
export class Pairing {
  constructor(private db: Database) {
    db.transaction(() => {
      for (const table of ["frames", "photos"]) {
        if (
          !db
            .query("SELECT 1 FROM pragma_table_info(?) WHERE name='gallery'")
            .get(table)
        )
          db.exec("ALTER TABLE " + table + " ADD COLUMN gallery INTEGER");
      }
      db.exec(`
 CREATE INDEX IF NOT EXISTS gallery_photos ON photos(gallery,id);
 CREATE INDEX IF NOT EXISTS gallery_frames ON frames(gallery);
 CREATE TABLE IF NOT EXISTS tickets(
 frame TEXT PRIMARY KEY REFERENCES frames(name) ON DELETE CASCADE,
 challenge TEXT NOT NULL, salt TEXT, code TEXT UNIQUE, expires INTEGER);
 CREATE TABLE IF NOT EXISTS attempts(actor INTEGER NOT NULL, ts INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS prompts(chat INTEGER,actor INTEGER,message INTEGER,frame TEXT REFERENCES frames(name) ON DELETE CASCADE, expires INTEGER, PRIMARY KEY(chat,actor,message));
 `);
    })();
  }
  // Explicit one-time upgrade. Never infer ownership from the next incoming chat.
  adoptLegacy() {
    this.db.transaction(() => {
      const chats = this.db
        .query<{ chat: number }, []>(
          "SELECT DISTINCT chat FROM sources JOIN photos ON photos.id=sources.photo WHERE gallery IS NULL",
        )
        .all();
      if (
        chats.length !== 1 ||
        !chats[0].chat ||
        this.db.query("SELECT 1 FROM frames WHERE gallery IS NOT NULL").get() ||
        this.db.query("SELECT 1 FROM tickets").get()
      )
        throw Error("Expected one legacy chat before enrollment");
      this.db.run("UPDATE photos SET gallery=? WHERE gallery IS NULL", [
        chats[0].chat,
      ]);
      this.db.run("UPDATE frames SET gallery=? WHERE gallery IS NULL", [
        chats[0].chat,
      ]);
    })();
  }
  challenge(frame: string) {
    this.db.run("INSERT OR IGNORE INTO tickets(frame,challenge) VALUES (?,?)", [
      frame,
      nonce(),
    ]);
    return this.db
      .query<{ challenge: string }, [string]>(
        "SELECT challenge FROM tickets WHERE frame=?",
      )
      .get(frame)!.challenge;
  }
  issue(frame: string, key: string, challenge: unknown, now = Date.now()) {
    if (typeof challenge !== "string") return null;
    return this.db.transaction(() => {
      const row = this.db
        .query<Ticket, [string, string]>(
          "SELECT salt, expires FROM tickets JOIN frames ON frame=name WHERE frame=? AND challenge=? AND gallery IS NULL",
        )
        .get(frame, challenge);
      if (!row) return null;
      if (row.expires > now) return digits(key, row.salt);
      this.db.run("UPDATE tickets SET code=NULL WHERE expires<=?", [now]);
      for (let i = 0; i < 10; i++) {
        const salt = nonce(),
          code = digits(key, salt);
        if (
          this.db.run(
            "UPDATE OR IGNORE tickets SET salt=?,code=?,expires=? WHERE frame=?",
            [salt, hash(code), now + lifetime, frame],
          ).changes
        )
          return code;
      }
      return null;
    })();
  }
  claim(chat: number, actor: number, code: string, now = Date.now()) {
    if (!/^\d{6}$/.test(code)) return null;
    return this.db.transaction(() => {
      this.db.run("DELETE FROM attempts WHERE ts<=?", [now - lifetime]);
      if (
        this.db
          .query(
            "SELECT count(*) FROM attempts HAVING count(*)>=60 OR sum(actor=?)>=5",
          )
          .get(actor)
      )
        return null;
      const ticket = this.db
        .query<{ frame: string }, [string, number]>(
          "SELECT frame FROM tickets WHERE code=? AND expires>?",
        )
        .get(hash(code), now);
      if (!ticket) {
        this.db.run("INSERT INTO attempts VALUES(?,?)", [actor, now]);
        return null;
      }
      const { frame } = ticket;
      if (
        !this.db.run(
          "UPDATE frames SET gallery=?,ack=NULL WHERE name=? AND gallery IS NULL",
          [chat, frame],
        ).changes
      )
        return null;
      this.db.run("DELETE FROM tickets WHERE frame=?", [frame]);
      const used = this.db
        .query<{ label: string }, [number, string]>(
          "SELECT coalesce(label,name) AS label FROM frames LEFT JOIN labels ON name=frame WHERE gallery=? AND name<>?",
        )
        .all(chat, frame);
      let i = 1;
      while (used.some((r) => r.label.toLowerCase() === "frame " + i)) i++;
      const label = "Frame " + i;
      this.db.run("INSERT OR REPLACE INTO labels VALUES(?,?)", [frame, label]);
      return { frame, label };
    })();
  }
  prompt(chat: number, actor: number, message: number, frame: string) {
    this.db.run("DELETE FROM prompts WHERE expires<=?", [Date.now()]);
    this.db.run("INSERT OR REPLACE INTO prompts VALUES(?,?,?,?,?)", [
      chat,
      actor,
      message,
      frame,
      Date.now() + lifetime,
    ]);
  }
  prompted(chat: number, actor: number, message: number) {
    return this.db
      .query<{ frame: string }, [number, number, number, number]>(
        "SELECT frame FROM prompts JOIN frames ON name=frame AND gallery=chat WHERE chat=? AND actor=? AND message=? AND expires>?",
      )
      .get(chat, actor, message, Date.now())?.frame;
  }
  unpair(chat: number, frame: string) {
    return this.db.transaction(() => {
      if (
        !this.db.run(
          "UPDATE frames SET gallery=NULL,ack=NULL,seen=NULL,battery=NULL WHERE name=? AND gallery=?",
          [frame, chat],
        ).changes
      )
        return false;
      for (const table of ["labels", "prompts", "tickets"])
        this.db.run("DELETE FROM " + table + " WHERE frame=?", [frame]);
      return true;
    })();
  }
  migrate(from: number, to: number) {
    this.db.transaction(() => {
      if (
        this.db
          .query(
            "SELECT 1 FROM frames WHERE gallery=? UNION SELECT 1 FROM photos WHERE gallery=?",
          )
          .get(to, to)
      )
        return;
      for (const table of ["frames", "photos"])
        this.db.run("UPDATE " + table + " SET gallery=? WHERE gallery=?", [
          to,
          from,
        ]);
      this.db.run("UPDATE sources SET chat=? WHERE chat=?", [to, from]);
      this.db.run("DELETE FROM prompts WHERE chat=?", [from]);
    })();
  }
}
