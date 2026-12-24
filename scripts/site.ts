import { pages } from "../src/site";
// Build only the files intended for a public static host.
import { rmSync } from "node:fs";
const out = "dist/public/";
rmSync(out, { recursive: true, force: true });

for (const [file, page] of pages) await Bun.write(out + file, page);
