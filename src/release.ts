import { generateKeyPairSync, sign } from "node:crypto";
import { writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { Service } from "./service";
import { release } from "./scene";
const [, , cmd, id, value, rotate, threshold] = process.argv;
const privateKey = "private-device/release.key";
if (cmd === "init") {
  mkdirSync("private-device", { recursive: true, mode: 0o700 });
  const keys = generateKeyPairSync("ed25519");
  writeFileSync(
    privateKey,
    keys.privateKey.export({ format: "pem", type: "pkcs8" }),
    { mode: 0o600, flag: "wx" },
  );
  writeFileSync(
    "private-device/release.pub",
    keys.publicKey.export({ format: "pem", type: "spki" }),
    { flag: "wx" },
  );
} else if (cmd === "sign") {
  const payload = JSON.stringify(release);
  const signature = sign(
    null,
    Buffer.from(payload),
    readFileSync(privateKey),
  ).toString("base64");
  writeFileSync(
    "private-device/" + release.version + ".json",
    JSON.stringify({ payload, signature }),
    { flag: "wx" },
  );
} else {
  const service = new Service(
    process.env.DATABASE_PATH || "./data/fridgenotes.db",
  );
  const u = service.updates;
  switch (cmd) {
    case "import":
      console.log("Verified", u.importBuild(await Bun.stdin.text()));
      break;
    case "enroll":
      service.db.transaction(() => u.enroll(id, value))();
      break;
    case "stage":
      if (!value) throw Error("Specify ID and version");
      u.stage(id, value);
      break;
    case "config":
      u.stage(id, undefined, {
        interval: Number(value),
        rotate: Number(rotate),
        threshold: Number(threshold),
      });
      break;
    case "promote":
      u.promote(id);
      break;
    case "rollback":
      u.rollback(id);
      break;
    case "status":
      break;
    default:
      throw Error(
        "Use init | sign | import | enroll ID [version] | stage ID version | promote version | config ID seconds rotation percent | rollback ID | status",
      );
  }
  console.log("Default", u.stable() ?? "unset");
  console.table(
    service.db
      .query(
        `SELECT frame,id,json_extract(good,'$.version') AS confirmed,json_extract(target,'$.version') AS target,
 json_extract(target,'$.interval') AS seconds,json_extract(target,'$.rotate') AS rotation,json_extract(target,'$.threshold') AS battery,
 CASE WHEN target=good THEN 'confirmed' ELSE 'pending' END AS state,attempts,datetime(contact/1000,'unixepoch') as contacted FROM devices`,
      )
      .all(),
  );
}
