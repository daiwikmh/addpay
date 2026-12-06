import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

export function jsonFile<T>(url: URL, initial: T) {
  const path = fileURLToPath(url);
  const value: T = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : initial;
  return {
    value,
    save: () => {
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.tmp`;
      writeFileSync(tmp, JSON.stringify(value));
      if (existsSync(path)) copyFileSync(path, `${path}.bak`);
      renameSync(tmp, path);
    },
  };
}
