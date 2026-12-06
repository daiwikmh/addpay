import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const RETRY_MS = 2000;
const rows = new Map<string, unknown>();
const pending = new Map<string, string>();
let pool: pg.Pool | null = null;
let flushing: Promise<void> | null = null;

export async function connectStore(url = process.env.DATABASE_URL) {
  if (!url) return false;
  pool = new pg.Pool({ connectionString: url, max: 2 });
  await pool.query("create table if not exists kv (key text primary key, value jsonb not null, updated_at timestamptz not null default now())");
  for (const row of (await pool.query<{ key: string; value: unknown }>("select key, value from kv")).rows) rows.set(row.key, row.value);
  return true;
}

async function flush() {
  while (pending.size) {
    const [key, json] = pending.entries().next().value!;
    pending.delete(key);
    try {
      await pool!.query("insert into kv (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value, updated_at = now()", [key, json]);
    } catch (error) {
      console.error(`db save ${key}: ${error instanceof Error ? error.message : String(error)}`);
      if (!pending.has(key)) pending.set(key, json);
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  }
  flushing = null;
}

const queue = (key: string, value: unknown) => {
  if (!pool) return;
  pending.set(key, JSON.stringify(value));
  flushing ??= flush();
};

export async function closeStore() {
  while (flushing) await flushing;
  await pool?.end();
}

export function jsonFile<T>(url: URL, initial: T) {
  const path = fileURLToPath(url);
  const key = basename(path);
  const local: T = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : initial;
  const value = (rows.has(key) ? rows.get(key) : local) as T;
  if (pool && !rows.has(key)) queue(key, value);
  return {
    value,
    save: () => {
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.tmp`;
      writeFileSync(tmp, JSON.stringify(value));
      if (existsSync(path)) copyFileSync(path, `${path}.bak`);
      renameSync(tmp, path);
      queue(key, value);
    },
  };
}
