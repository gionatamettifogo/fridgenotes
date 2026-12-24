import { readFileSync, existsSync } from "node:fs";
import { parseEnv } from "node:util";

export function accessPolicy(file = ".env") {
  const local = existsSync(file);
  return (id: number) => {
    try {
      const value = local
        ? parseEnv(readFileSync(file, "utf8")).TELEGRAM_ALLOWED_USER_IDS
        : process.env.TELEGRAM_ALLOWED_USER_IDS;
      if (local && value === undefined) return false;
      const list = (value ?? "").trim();
      return (
        !list || list.split(",").some((entry) => entry.trim() === String(id))
      );
    } catch {
      return false;
    }
  };
}
