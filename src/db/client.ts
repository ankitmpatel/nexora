import path from "node:path";
import fs from "node:fs";
import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import * as schema from "./schema";

export const DATA_DIR = process.env.DATA_DIR ?? path.join(process.cwd(), "data");

type DB = BetterSQLite3Database<typeof schema> & { $client: Database.Database };

// Keep one connection across Next.js dev hot reloads.
const g = globalThis as unknown as { __db?: DB };

function open(): DB {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const sqlite = new Database(path.join(DATA_DIR, "app.db"));
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 5000");
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: path.join(process.cwd(), "src/db/migrations") });
  return db;
}

export const db: DB = g.__db ?? (g.__db = open());
export { schema };
