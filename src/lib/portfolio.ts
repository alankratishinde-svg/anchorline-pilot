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

/** One plain line on what the system has done so far (no trade-level or other-family detail). */
export async function activityLine(env: string): Promise<string> {
  const r = await one(`select (select min(started_at) from runs where env=$1) since,
    (select count(*)::int from decisions where env=$1) reviewed,
    (select count(*)::int from cycles where env=$1 and state='closed') closed,
    (select count(*)::int from cycles where env=$1 and state in ('open','exiting')) open`, [env]);
  if (!r?.since) return "Monitoring has not started yet.";
  const since = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(r.since));
  const trades = r.closed + r.open === 0 ? "no qualifying trade yet" : `${r.closed} completed trade${r.closed === 1 ? "" : "s"}, ${r.open} open`;
  return `Monitoring since ${since} IST · ${r.reviewed} news event${r.reviewed === 1 ? "" : "s"} reviewed · ${trades}.`;
}
