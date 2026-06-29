import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, "migrations");

export type QueryParam = string | number | bigint | boolean | null | Date | string[] | Uint8Array;

/** Thin wrapper over PGlite so callers don't depend on the driver directly. */
export class Db {
  private constructor(private readonly pg: PGlite) {}

  /** Create a fresh in-memory database with all migrations applied. */
  static async createInMemory(): Promise<Db> {
    const pg = new PGlite();
    const db = new Db(pg);
    await db.migrate();
    return db;
  }

  /** Open a persistent database at dataDir (production). */
  static async open(dataDir: string): Promise<Db> {
    const pg = new PGlite(dataDir);
    const db = new Db(pg);
    await db.migrate();
    return db;
  }

  async migrate(): Promise<void> {
    const files = readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith(".sql"))
      .sort();
    for (const f of files) {
      const sql = readFileSync(join(MIGRATIONS_DIR, f), "utf8");
      await this.pg.exec(sql);
    }
  }

  async query<T = Record<string, unknown>>(
    sql: string,
    params: QueryParam[] = [],
  ): Promise<T[]> {
    const res = await this.pg.query<T>(sql, params as unknown[]);
    return res.rows;
  }

  async exec(sql: string): Promise<void> {
    await this.pg.exec(sql);
  }

  /** Run fn inside a transaction; rolls back on throw. */
  async tx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.pg.transaction(async (t) => {
      return fn(new Tx(t));
    }) as Promise<T>;
  }

  async close(): Promise<void> {
    await this.pg.close();
  }
}

/** Transaction handle. Same query surface, scoped to the tx. */
export class Tx {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(private readonly t: any) {}

  async query<T = Record<string, unknown>>(
    sql: string,
    params: QueryParam[] = [],
  ): Promise<T[]> {
    const res = await this.t.query(sql, params as unknown[]);
    return res.rows as T[];
  }

  async exec(sql: string): Promise<void> {
    await this.t.exec(sql);
  }
}
