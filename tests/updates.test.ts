import { test, expect } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { Service } from "../src/service";
import { release, scene } from "../src/scene";

test("signed device-specific updates, staging, confirmation and recovery", async () => {
  const root = mkdtempSync(tmpdir() + "/notes-");
  const service = new Service(root + "/db");
  try {
    const u = service.updates;
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    writeFileSync(
      root + "/release.pub",
      publicKey.export({ format: "pem", type: "spki" }),
    );
    mkdirSync(root + "/scenes");
    for (const version of ["1.0.0", "1.1.0"]) {
      const payload = JSON.stringify({ ...release, version });
      const signature = sign(null, Buffer.from(payload), privateKey).toString(
        "base64",
      );
      expect(() =>
        u.importBuild(JSON.stringify({ payload: payload + " ", signature })),
      ).toThrow();
      u.importBuild(JSON.stringify({ payload, signature }));
    }
    const register = (frame: string) => {
      const key = service.register(frame);
      const prefix = root + "/scenes/" + frame;
      writeFileSync(
        prefix + ".json",
        JSON.stringify(scene("https://example.org", key)),
      );
      const id = u.enroll(frame, "1.0.0");
      const { apiKey } = JSON.parse(readFileSync(prefix + ".backend", "utf8"));
      const call = (
        route: string,
        token = apiKey,
        body?: object,
        etag?: string,
      ) =>
        service.handle(
          new Request(
            "https://example.org/api/" +
              (route === "installed" ? "v1/" : "frames/" + id + "/embedded/") +
              route,
            {
              headers: {
                Authorization: "Bearer " + token,
                ...(etag ? { "If-None-Match": etag } : {}),
              },
              method: body ? "POST" : "GET",
              body: JSON.stringify(body),
            },
          ),
        );
      const confirm = () =>
        call("installed", key, {
          revision: JSON.parse(u.device(frame).target).revision,
        });
      return { call, confirm, key, apiKey };
    };
    const a = register("A"),
      b = register("B"),
      c = register("C");
    expect((await a.call("scenes", b.apiKey)).status).toBe(401);
    expect((await a.call("scenes", a.key)).status).toBe(401);
    const res = await a.call("scenes?patch=1");
    const tag = res.headers.get("etag")!;
    const code = (await res.json())[0].apps.photo.sources["app.ts"];
    expect(code).toContain(a.key);
    expect(code).not.toContain(b.key);
    expect((await a.call("scenes", undefined, undefined, tag)).status).toBe(
      304,
    );
    expect(
      await (
        await a.call("commands", undefined, { scenes_checksum: tag })
      ).json(),
    ).toMatchObject({ sync: false });
    for (const dev of [a, b, c]) expect((await dev.confirm()).status).toBe(200);
    u.stage("A", "1.1.0");
    const patch = await a.call("scenes?patch=1", undefined, undefined, tag);
    expect(patch.headers.get("etag")).not.toBe(tag);
    const change = await patch.json();
    expect(change).toMatchObject({ patch: true, base: tag, order: ["notes"] });
    expect(change.put[0].apps.photo.version).toBe("1.1.0");
    expect(change.put[0].apps.photo.sources["app.ts"]).toContain(a.key);
    await c.call("commands", undefined, { scenes_checksum: "local" });
    expect((await (await c.call("scenes?patch=1")).json()).base).toBe("local");
    expect(
      Array.isArray(await (await c.call("scenes?patch=1")).json()),
    ).toBeTrue();
    expect(
      Array.isArray(
        await (await a.call("scenes", undefined, undefined, tag)).json(),
      ),
    ).toBeTrue();
    expect(() => u.promote("1.1.0")).toThrow();
    expect(
      (await a.call("installed", a.key, { revision: JSON.parse(tag) })).status,
    ).toBe(409);
    await a.confirm();
    u.promote("1.1.0");
    expect(u.stable()).toBe("1.1.0");
    expect(JSON.parse(u.device("B").target).version).toBe("1.1.0");
    await b.call("scenes");
    for (let i = 0; i < 3; i++) {
      service.db.run(
        "UPDATE devices SET attempted=attempted-310000 WHERE frame='B'",
      );
      await b.call("commands", undefined, {});
    }
    expect(JSON.parse(u.device("B").target).version).toBe("1.0.0");
    expect(() =>
      u.stage("A", undefined, { interval: 0, threshold: 20, rotate: 90 }),
    ).toThrow();
    u.stage("A", undefined, { interval: 3600, threshold: 20, rotate: 90 });
    expect((await (await a.call("settings")).json()).frame.rotate).toBe(90);
    expect(
      (await (await a.call("scenes")).json())[0].settings.refreshInterval,
    ).toBe(3600);
    await a.confirm();
    u.rollback("A");
    expect(JSON.parse(u.device("A").target).rotate).toBe(270);
    service.db.run("DELETE FROM frames WHERE name='C'");
    expect((await c.call("scenes")).status).toBe(401);
  } finally {
    service.db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
