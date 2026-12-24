import type { Database } from "bun:sqlite";
import { createHash, randomBytes, verify } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { defaults, scene, type release } from "./scene";

type Profile = typeof defaults;
type Target = Profile & { version: string; revision: string };
type Device = {
  frame: string;
  id: number;
  target: string;
  good: string | null;
  previous: string | null;
  attempts: number;
  attempted: number;
};
const hash = (key: string) => createHash("sha256").update(key).digest("hex");
const token = () => randomBytes(32).toString("hex");
const decode = (s: string): Target => JSON.parse(s);

export class Updates {
  // A USB-installed scene reports "local" in the command poll but omits
  // If-None-Match on its first forced fetch. Consume this hint just once.
  private localBase = new Map<number, number>();
  constructor(
    private db: Database,
    private dir: string,
  ) {
    db.exec(`
 CREATE TABLE IF NOT EXISTS builds(version TEXT PRIMARY KEY, artifact TEXT NOT NULL, stable INTEGER UNIQUE);
 CREATE TABLE IF NOT EXISTS devices(
 id INTEGER PRIMARY KEY AUTOINCREMENT,frame TEXT UNIQUE NOT NULL REFERENCES frames(name) ON DELETE CASCADE,
 auth TEXT UNIQUE NOT NULL,target TEXT NOT NULL,good TEXT,previous TEXT,
 attempts INTEGER NOT NULL DEFAULT 0,attempted INTEGER NOT NULL DEFAULT 0,contact INTEGER);
 `);
  }
  private verifyArtifact(artifact: string): typeof release {
    const { payload, signature } = JSON.parse(artifact);
    if (
      !verify(
        null,
        Buffer.from(payload),
        readFileSync(this.dir + "/release.pub"),
        Buffer.from(signature, "base64"),
      )
    )
      throw Error("Invalid release signature");
    const build = JSON.parse(payload);
    if (
      !/^\d+\.\d+\.\d+$/.test(build.version) ||
      typeof build.source !== "string" ||
      !build.source
    )
      throw Error("Invalid build");
    return build;
  }
  importBuild(artifact: string) {
    const { version } = this.verifyArtifact(artifact);
    this.db.run("INSERT INTO builds(version,artifact) VALUES(?,?)", [
      version,
      artifact,
    ]);
    return version;
  }
  build(version: string) {
    const row = this.db
      .query<{ artifact: string }, [string]>(
        "SELECT artifact FROM builds WHERE version=?",
      )
      .get(version);
    if (!row) throw Error("Unknown release");
    const build = this.verifyArtifact(row.artifact);
    if (build.version !== version) throw Error("Version mismatch");
    return build;
  }
  stable() {
    return this.db
      .query<{ version: string }, []>(
        "SELECT version FROM builds WHERE stable=1",
      )
      .get()?.version;
  }
  private credentials(frame: string) {
    if (!/^[a-zA-Z0-9_-]{1,48}$/.test(frame)) throw Error("Invalid ID");
    const code = JSON.parse(
      readFileSync(this.dir + "/scenes/" + frame + ".json", "utf8"),
    ).apps.photo.sources["app.ts"];
    const match = code.match(
      /^const origin = "(https:\/\/[a-z0-9.-]+(?::\d+)?)", key = "([a-f0-9]{64})";/,
    );
    if (
      !match ||
      !this.db
        .query("SELECT 1 FROM frames WHERE name=? AND digest=?")
        .get(frame, hash(match[2]))
    )
      throw Error("Expected matching private HTTPS scene");
    return { origin: match[1], key: match[2] };
  }
  enroll(frame: string, version = this.stable()) {
    if (!version) throw Error("Specify an initial release");
    this.build(version);
    const { origin } = this.credentials(frame);
    const apiKey = token();
    const target = JSON.stringify({
      ...defaults,
      version,
      revision: token().slice(0, 24),
    });
    const id = Number(
      this.db.run("INSERT INTO devices(frame,auth,target) VALUES (?,?,?)", [
        frame,
        hash(apiKey),
        target,
      ]).lastInsertRowid,
    );
    writeFileSync(
      this.dir + "/scenes/" + frame + ".backend",
      JSON.stringify({ id, apiKey, origin }),
      { flag: "wx", mode: 0o600 },
    );
    return id;
  }
  device(frame: string) {
    const d = this.db
      .query<Device, [string]>("SELECT * FROM devices WHERE frame=?")
      .get(frame);
    if (!d) throw Error("Unknown device");
    return d;
  }
  stage(frame: string, version?: string, profile?: Profile) {
    const device = this.device(frame);
    const current = decode(device.target);
    const next = profile ?? current;
    if (
      ![90, 270].includes(next.rotate) ||
      ![3600, 7200, 10800, 14400, 21600, 28800, 43200, 86400].includes(
        next.interval,
      ) ||
      !Number.isInteger(next.threshold) ||
      next.threshold < 0 ||
      next.threshold > 100
    )
      throw Error("Invalid settings");
    version = version ?? current.version;
    this.build(version);
    if (current.version === version && !profile) return;
    if (device.good !== device.target)
      throw Error("Wait for pending install or roll back first");
    this.assign(frame, { ...next, version });
  }
  private assign(frame: string, t: Profile & { version: string }) {
    const target = JSON.stringify({ ...t, revision: token().slice(0, 24) });
    this.db.run(
      "UPDATE devices SET target=?,attempts=0,attempted=0 WHERE frame=?",
      [target, frame],
    );
  }
  rollback(frame: string) {
    const d = this.device(frame);
    const fallback = d.good === d.target ? d.previous : d.good;
    if (!fallback) throw Error("No earlier confirmed release");
    this.build(decode(fallback).version);
    this.assign(frame, decode(fallback));
  }
  promote(version: string) {
    this.db.transaction(() => {
      this.build(version);
      if (
        !this.db
          .query(
            "SELECT 1 FROM devices WHERE target=good AND json_extract(good,'$.version')=?",
          )
          .get(version)
      )
        throw Error("Test on one device first");
      for (const { frame } of this.db
        .query<{ frame: string }, []>("SELECT frame FROM devices")
        .all())
        this.stage(frame, version);
      this.db.run("UPDATE builds SET stable=NULL");
      this.db.run("UPDATE builds SET stable=1 WHERE version=?", [version]);
    })();
  }
  confirm(digest: string, revision: unknown) {
    if (typeof revision !== "string") return false;
    return (
      this.db.run(
        `UPDATE devices SET previous=CASE WHEN good=target THEN previous ELSE good END,good=target,attempts=0,attempted=0
 WHERE frame=(SELECT name FROM frames WHERE digest=?) AND json_extract(target,'$.revision')=?`,
        [digest, revision],
      ).changes === 1
    );
  }
  async handle(req: Request, path: string, digest?: string) {
    const match = path.match(
      /^\/api\/frames\/(\d+)\/embedded\/(commands|settings|scenes|image)$/,
    );
    if (!match) return new Response(null, { status: 404 });
    const id = Number(match[1]);
    const d =
      digest &&
      this.db
        .query<Device, [number, string]>(
          "SELECT * FROM devices WHERE id=? AND auth=?",
        )
        .get(id, digest);
    if (!d) return new Response(null, { status: 401 });
    const route = match[2];
    // FrameOS pushes display previews automatically. Discard without storage.
    if (route === "image" && req.method === "POST") {
      await req.arrayBuffer();
      return new Response(null, { status: 200 });
    }
    if (
      route === "image" ||
      req.method !== (route === "commands" ? "POST" : "GET")
    )
      return new Response(null, { status: 405 });
    const cache = { "Cache-Control": "private, no-store, no-transform" };
    const target = decode(d.target);
    const etag = '"' + target.revision + '"';
    if (route === "commands") {
      const hello = await req.json().catch(() => null);
      if (!hello) return new Response(null, { status: 400 });
      if (hello.scenes_checksum === "local") this.localBase.set(id, Date.now());
      else this.localBase.delete(id);
      // Count separate online check-ins only. A forced sync also reports immediately.
      const sync = this.db.transaction(() => {
        const live = this.device(d.frame);
        const now = Date.now();
        this.db.run("UPDATE devices SET contact=? WHERE id=?", [now, id]);
        if (
          live.good !== live.target &&
          live.attempted &&
          now - live.attempted >= 300000
        ) {
          if (live.attempts >= 3 && live.good) {
            this.rollback(live.frame);
            return true;
          }
          this.db.run(
            "UPDATE devices SET attempts=attempts+1,attempted=? WHERE id=?",
            [now, id],
          );
        }
        return (
          (typeof hello.scenes_checksum === "string"
            ? hello.scenes_checksum
            : ""
          ).replaceAll('"', "") !== decode(live.target).revision
        );
      })();
      return Response.json({ commands: [], sync }, { headers: cache });
    }
    const headers = { ...cache, ETag: etag };
    if (req.headers.get("if-none-match") === etag)
      return new Response(null, { status: 304, headers });
    if (route === "settings")
      return Response.json(
        { settings: {}, frame: { rotate: target.rotate } },
        { headers },
      );
    const build = this.build(target.version);
    const { origin, key } = this.credentials(d.frame);
    const payload = scene(origin, key, build, target, target.revision);
    if (d.target !== d.good && !d.attempted)
      this.db.run("UPDATE devices SET attempts=1,attempted=? WHERE id=?", [
        Date.now(),
        id,
      ]);
    // FrameOS 2026.12.8 clears the resident scene ID when it hot-loads a
    // whole array. Its recorder then stops after three audio blocks. A patch
    // goes through the slot store, which restores the ID before rendering.
    const local = this.localBase.get(id);
    this.localBase.delete(id);
    const base =
      req.headers.get("if-none-match") ??
      (local && Date.now() - local < 60000 ? "local" : null);
    if (
      new URL(req.url).searchParams.get("patch") === "1" &&
      base &&
      /^(?:local|"[a-f0-9]{24}")$/.test(base)
    ) {
      return Response.json(
        { patch: true, base, order: [payload.id], put: [payload] },
        { headers },
      );
    }
    return Response.json([payload], { headers });
  }
}
