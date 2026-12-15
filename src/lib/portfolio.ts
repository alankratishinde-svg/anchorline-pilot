import "server-only";
import { q, one } from "./db";

/** Snapshot series for the pilot (production data only; replay never mixed in). */
export async function series(env: string) {
  const rows = await q(`select observed_at, equity, cash, long_value from snapshots where env=$1 order by observed_at`, [env]);
  return rows.map((r) => ({ at: new Date(r.observed_at), equity: Number(r.equity), cash: Number(r.cash), long: Number(r.long_value) }));
}
export async function latest(env: string) {
  return one(`select observed_at, equity, cash, long_value from snapshots where env=$1 order by observed_at desc limit 1`, [env]);
}
