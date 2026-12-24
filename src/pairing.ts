import { encode } from "uqr";
import type { Database } from "bun:sqlite";
import { createHash, createHmac, randomInt, randomBytes } from "node:crypto";

const lifetime = 30 * 60 * 1000;
const rateWindow = 15 * 60 * 1000;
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
 CREATE TABLE IF NOT EXISTS links(
 frame TEXT PRIMARY KEY REFERENCES tickets(frame) ON DELETE CASCADE,
 digest TEXT UNIQUE NOT NULL);
 CREATE TABLE IF NOT EXISTS scans(
 id TEXT PRIMARY KEY, actor INTEGER NOT NULL, picker INTEGER UNIQUE NOT NULL,
 frame TEXT NOT NULL REFERENCES links(frame) ON DELETE CASCADE,
 destination INTEGER, UNIQUE(frame,actor));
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
      this.db.run(
        "DELETE FROM links WHERE frame IN (SELECT frame FROM tickets WHERE expires<=?)",
        [now],
      );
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
      this.db.run("DELETE FROM attempts WHERE ts<=?", [now - rateWindow]);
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
      return this.attach(frame, chat);
    })();
  }
  private attach(frame: string, chat: number) {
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
  }
  // Scheduled wakes must not create another 30-minute polling window.
  expired(frame: string, now = Date.now()) {
    return !!this.db
      .query("SELECT 1 FROM tickets WHERE frame=? AND expires<=?")
      .get(frame, now);
  }
  // The QR and short code share one expiring ticket. Only their hashes are stored.
  screen(
    frame: string,
    key: string,
    challenge: unknown,
    bot: string,
    now = Date.now(),
  ) {
    const code = this.issue(frame, key, challenge, now);
    if (!code) return null;
    const { salt } = this.db
      .query<Ticket, [string]>("SELECT salt,expires FROM tickets WHERE frame=?")
      .get(frame)!;
    const token = createHmac("sha256", key)
      .update("pair:" + salt)
      .digest()
      .subarray(0, 16)
      .toString("base64url");
    if (
      this.db.run("INSERT OR IGNORE INTO links VALUES(?,?)", [
        frame,
        hash(token),
      ]).changes
    ) {
      // A still-valid numeric ticket from an older server gets a full QR window once.
      this.db.run("UPDATE tickets SET expires=? WHERE frame=?", [
        now + lifetime,
        frame,
      ]);
    }
    const qr = encode("https://t.me/" + bot + "?start=pair_" + token, {
      border: 0,
      ecc: "M",
    }).data.map((row) => row.map((bit) => (bit ? "1" : "0")).join(""));
    return { code, bot, qr, poll: true };
  }
  scan(token: string, actor: number, now = Date.now()) {
    const row = this.db
      .query<{ frame: string }, [string, number]>(
        "SELECT frame FROM links JOIN tickets USING(frame) WHERE digest=? AND expires>?",
      )
      .get(hash(token), now);
    if (!row) return null;
    const id = nonce();
    this.db.run(
      "INSERT INTO scans(id,actor,picker,frame) VALUES(?,?,?,?) ON CONFLICT(frame,actor) DO UPDATE SET id=excluded.id,picker=excluded.picker,destination=NULL",
      [id, actor, randomInt(1, 2147483647), row.frame],
    );
    return id;
  }
  session(id: string | number, actor: number, now = Date.now()) {
    return this.db
      .query<
        {
          id: string;
          frame: string;
          picker: number;
          destination: number | null;
        },
        [string | number, number, number]
      >(
        "SELECT id,frame,picker,destination FROM scans JOIN tickets USING(frame) WHERE " +
          (typeof id === "string" ? "id" : "picker") +
          "=? AND actor=? AND expires>?",
      )
      .get(id, actor, now);
  }
  cancel(id: string, actor: number) {
    this.db.run("DELETE FROM scans WHERE id=? AND actor=?", [id, actor]);
  }
  select(id: string, actor: number, chat: number) {
    return (
      this.db.run(
        "UPDATE scans SET destination=? WHERE id=? AND actor=? AND destination IS NULL",
        [chat, id, actor],
      ).changes === 1
    );
  }
  confirm(id: string, actor: number, chat: number, now = Date.now()) {
    return this.db.transaction(() => {
      const scan = this.session(id, actor, now);
      if (!scan || scan.destination !== chat) return null;
      return this.attach(scan.frame, chat);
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
