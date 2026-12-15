import "server-only";
import { Pool, type PoolClient } from "@neondatabase/serverless";
import { need } from "./config";

let pool: Pool | null = null;
function getPool(): Pool {
  if (!pool) pool = new Pool({ connectionString: need("DATABASE_URL"), max: 3 });
  return pool;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = Record<string, any>;

export async function q<T extends Row = Row>(sql: string, params: unknown[] = []): Promise<T[]> {
  const r = await getPool().query(sql, params);
  return r.rows as T[];
}

export async function one<T extends Row = Row>(sql: string, params: unknown[] = []): Promise<T | null> {
  return (await q<T>(sql, params))[0] ?? null;
}

/** Short DB transaction. Never perform network calls inside `fn`. */
export async function tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await getPool().connect();
  try {
    await c.query("begin");
    const out = await fn(c);
    await c.query("commit");
    return out;
  } catch (e) {
    await c.query("rollback").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/** For queries that always return a row (aggregates). */
export async function row<T extends Row = Row>(sql: string, params: unknown[] = []): Promise<T> {
  const r = (await q<T>(sql, params))[0];
  if (!r) throw new Error("expected a row");
  return r;
}
