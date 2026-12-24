import { Service } from "./service";
import { scene } from "./scene";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";

const [, , action, name] = process.argv;
const service = new Service(
  process.env.DATABASE_PATH || "./data/fridgenotes.db",
);
if (action === "list") console.table(service.frames());
else if (action === "adopt-legacy") {
  service.pairing.adoptLegacy();
  console.log("Legacy frames and photos assigned to their single source chat.");
} else if (action === "rename") {
  if (!name || !service.rename(name, process.argv.slice(4).join(" ")))
    throw Error("Use bun run frame rename ID New name (up to 48 characters)");
  console.table(service.frames());
} else {
  if (
    !/^[a-zA-Z0-9_-]{1,48}$/.test(name || "") ||
    !["add", "revoke"].includes(action)
  )
    throw Error(
      "Usage: bun run frame list | add NAME | rename ID NAME | revoke NAME",
    );
  const file = `data/scenes/${name}.json`;
  if (action === "revoke") {
    service.db.run("DELETE FROM frames WHERE name=?", [name]);
    rmSync(`data/scenes/${name}.backend`, { force: true });
    rmSync(file, { force: true });
  } else {
    const local = process.argv[4] === "--lan";
    const url = new URL(
      local ? process.argv[5] : process.env.PUBLIC_BASE_URL || "",
    );
    const privateHost =
      /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(url.hostname) &&
      /^([0-9]+\.){3}[0-9]+$/.test(url.hostname);
    const lan = local && privateHost && url.protocol === "http:";
    if ((!lan && url.protocol !== "https:") || url.href !== url.origin + "/")
      throw Error("Set PUBLIC_BASE_URL to an HTTPS origin");
    mkdirSync("data/scenes", { recursive: true, mode: 0o700 });
    service.db.transaction(() => {
      const key = service.register(name);
      const stable = local ? undefined : service.updates.stable();
      const bootstrap = scene(
        url.origin,
        key,
        stable ? service.updates.build(stable) : undefined,
      );
      writeFileSync(file, JSON.stringify(bootstrap, null, 2), {
        flag: "wx",
        mode: 0o600,
      });
      try {
        if (stable) service.updates.enroll(name, stable);
      } catch (error) {
        rmSync(file);
        throw error;
      }
    })();
    console.log("Private FrameOS scene created at", file);
  }
}
