// Real-database concurrency test for the reservation lock. Runs only when TEST_DATABASE_URL
// points at an ISOLATED branch (never production). Uses env "dbtest" so no pilot rows are counted.
import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync, existsSync } from "node:fs";

const envFile = ".env.test.local";
if (!process.env.TEST_DATABASE_URL && existsSync(envFile)) {
  for (const l of readFileSync(envFile, "utf8").split("\n")) { const m = l.match(/^TEST_DATABASE_URL=(.+)$/); if (m) process.env.TEST_DATABASE_URL = m[1]; }
}
const url = process.env.TEST_DATABASE_URL;
const run = url && !/prod/i.test(url) ? describe : describe.skip;

run("reservation lock on a real Postgres (isolated branch)", () => {
  let reserve: typeof import("@/lib/research/gateway").reserve;
  let q: typeof import("@/lib/db").q;
  const env = `dbtest${Date.now()}`;
  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    ({ reserve } = await import("@/lib/research/gateway"));
    ({ q } = await import("@/lib/db"));
  });

  it("two workers competing for the last slot → exactly one reservation", async () => {
    process.env.GEMINI_DAILY_CALL_CAP = "1";
    const results = await Promise.all([1, 2].map((i) => reserve(env, { runId: i, eventId: i, seq: 1, purpose: "analysis" })));
    expect(results.filter((r) => r.ok).length).toBe(1);
    const rows = await q(`select count(*)::int n from model_attempts where env=$1`, [env]);
    expect(rows[0].n).toBe(1);
  }, 60_000);

  it("ten concurrent reservations with three slots → exactly three", async () => {
    const e2 = `${env}b`;
    process.env.GEMINI_DAILY_CALL_CAP = "3";
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => reserve(e2, { runId: i, eventId: i, seq: 1, purpose: "analysis" })));
    expect(results.filter((r) => r.ok).length).toBe(3);
    const blocked = results.filter((r) => !r.ok);
    expect(blocked.every((r) => !r.ok && r.reason === "deferred_budget")).toBe(true);
  }, 60_000);

  it("unfinalized reservations keep counting (no silent recovery)", async () => {
    process.env.GEMINI_DAILY_CALL_CAP = "1";
    const r = await reserve(env, { runId: 9, eventId: 9, seq: 1, purpose: "analysis" });
    expect(r.ok).toBe(false);
  }, 60_000);
});
