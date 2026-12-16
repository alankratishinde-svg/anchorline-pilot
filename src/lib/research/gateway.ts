// The ONLY path for production model requests. Reserve (atomic, DB time) → dispatch → finalize.
// The reservation lock is never held across the network call.
import "server-only";
import { randomUUID } from "node:crypto";
import { q, tx } from "../db";
import { settings } from "../config";
import { admit, legacyPhysical, categorize, cooldownFrom, type AttemptCategory } from "./budget";
import { research, type ModelCall } from "./gemini";
import type { ResearchInput } from "./validate";

export const scopeOf = (env: string) => `${env}:gemini`;

export type Reservation = { ok: true; attemptId: string; usedBefore: number } | { ok: false; reason: "deferred_budget" | "rate_limited"; used: number; nextAt: string | null };

/** Count-and-reserve under a row lock; fresh count after the lock is acquired. */
export async function reserve(env: string, meta: { runId: number; eventId: number; seq: number; purpose: string }): Promise<Reservation> {
  const scope = scopeOf(env);
  const cap = settings.geminiDailyCallCap();
  return tx(async (db) => {
    await db.query(`insert into model_budget(scope) values($1) on conflict do nothing`, [scope]);
    const lock = (await db.query(`select cooldown_until, now() as now from model_budget where scope=$1 for update`, [scope])).rows[0];
    const dbNow = new Date(lock.now);
    const attempts = (await db.query(`select reserved_at from model_attempts where scope=$1 and reserved_at > now() - interval '24 hours'`, [scope])).rows.map((r) => new Date(r.reserved_at).toISOString());
    const legacy = (await db.query(`select at, retries from usage where env=$1 and provider='gemini' and attempt_id is null and at > now() - interval '24 hours'`, [env])).rows;
    const used = [...attempts, ...legacyPhysical(legacy.map((r) => ({ at: new Date(r.at).toISOString(), retries: Number(r.retries) })))];
    const a = admit(used, cap, dbNow, lock.cooldown_until ? new Date(lock.cooldown_until).toISOString() : null);
    if (!a.ok) return a;
    const id = randomUUID();
    await db.query(`insert into model_attempts(id,scope,env,run_id,event_id,provider,model,prompt_version,attempt_seq,purpose) values($1,$2,$3,$4,$5,'gemini',$6,$7,$8,$9)`,
      [id, scope, env, meta.runId, meta.eventId, settings.geminiModel(), settings.promptVersion, meta.seq, meta.purpose]);
    return { ok: true as const, attemptId: id, usedBefore: a.used };
  });
}

export async function finalize(env: string, attemptId: string, call: ModelCall, category: AttemptCategory, validation: string | null, meta: { runId: number; eventId: number; sessionDate: string }) {
  await q(`update model_attempts set finished_at=now(), category=$2, http_status=$3, latency_ms=$4, tokens_in=$5, tokens_out=$6, validation=$7, error_redacted=$8 where id=$1 and category='reserved'`,
    [attemptId, category, call.status ?? null, call.latencyMs, call.tokensIn, call.tokensOut, validation, call.error ? call.error.slice(0, 200) : null]);
  // One cost row per physical request, linked to its attempt (excluded from the legacy count).
  await q(`insert into usage(env,session_date,run_id,item,provider,model,tokens_in,tokens_out,retries,latency_ms,price_version,free_tier,est_cost_usd,ok,attempt_id) values($1,$2,$3,$4,'gemini',$5,$6,$7,0,$8,$9,true,$10,$11,$12)`,
    [env, meta.sessionDate, meta.runId, `event:${meta.eventId}`, settings.geminiModel(), call.tokensIn, call.tokensOut, call.latencyMs, process.env.GEMINI_PRICE_VERSION ?? null, estCost(call.tokensIn, call.tokensOut), category === "ok", attemptId]);
  if (category === "rate_limited") {
    await q(`update model_budget set cooldown_until=greatest(coalesce(cooldown_until, now()), $2::timestamptz), cooldown_reason='provider 429', updated_at=now() where scope=$1`,
      [scopeOf(env), cooldownFrom(call.retryAfter ?? null, new Date())]);
  }
}

/** Reservations that never finalized (crash, kill) stay counted and are reported as unknown. */
export async function markStaleUnknown(env: string) {
  await q(`update model_attempts set category='unknown', finished_at=now(), error_redacted='no outcome recorded (run ended); slot kept' where scope=$1 and category='reserved' and reserved_at < now() - interval '5 minutes'`, [scopeOf(env)]);
}

export async function dispatch(input: ResearchInput, correction?: string): Promise<ModelCall & { category: AttemptCategory }> {
  const call = await research(input, correction);
  return { ...call, category: categorize({ ok: call.ok, status: call.status, error: call.error, parsed: call.output !== null }) };
}

export async function budgetStatus(env: string) {
  const scope = scopeOf(env);
  const [att, leg, b] = await Promise.all([
    q(`select reserved_at from model_attempts where scope=$1 and reserved_at > now() - interval '24 hours'`, [scope]),
    q(`select at, retries from usage where env=$1 and provider='gemini' and attempt_id is null and at > now() - interval '24 hours'`, [env]),
    q(`select cooldown_until, now() as now from model_budget where scope=$1`, [scope]),
  ]);
  const used = [...att.map((r) => new Date(r.reserved_at).toISOString()), ...legacyPhysical(leg.map((r) => ({ at: new Date(r.at).toISOString(), retries: Number(r.retries) })))];
  const now = b[0]?.now ? new Date(b[0].now) : new Date();
  const a = admit(used, settings.geminiDailyCallCap(), now, b[0]?.cooldown_until ? new Date(b[0].cooldown_until).toISOString() : null);
  return { cap: settings.geminiDailyCallCap(), used: used.length, legacyEstimated: leg.length > 0, admission: a };
}

/** Estimated list-price equivalent, only when unit rates are configured; otherwise unknown. */
function estCost(tin: number | null, tout: number | null): string | null {
  const pi = process.env.GEMINI_EST_PRICE_IN_PER_M, po = process.env.GEMINI_EST_PRICE_OUT_PER_M;
  if (!pi || !po || tin === null || tout === null) return null;
  return ((tin * Number(pi) + tout * Number(po)) / 1e6).toFixed(6);
}
