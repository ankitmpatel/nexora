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

const MIGRATIONS = path.join(process.cwd(), "src/db/migrations");

function open(): DB {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const sqlite = new Database(path.join(DATA_DIR, "app.db"));
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 5000");
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: MIGRATIONS });
  return db;
}

const reused = g.__db;
export const db: DB = reused ?? (g.__db = open());
// The connection outlives dev hot reloads, so code that expects a migration added since it opened
// would query columns that don't exist yet. Applied migrations are skipped, so this is cheap.
if (reused) migrate(db, { migrationsFolder: MIGRATIONS });
export { schema };
