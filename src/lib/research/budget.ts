// Rolling model-call budget. Pure rules here; the DB reservation lives in gateway.ts.
// Every physical request counts: successes, failures, retries, timeouts and reservations
// whose outcome is unknown. Nothing frees a slot except time.

export const DAY_MS = 24 * 60 * 60_000;

export type Admission =
  | { ok: true; used: number; remainingAfter: number }
  | { ok: false; reason: "deferred_budget" | "rate_limited"; used: number; nextAt: string | null };

/**
 * @param usedAt timestamps (ISO) of every counted attempt in the trailing 24 h, any order
 * @param cooldownUntil provider back-off (429 Retry-After), if any
 */
export function admit(usedAt: string[], cap: number, now: Date, cooldownUntil: string | null): Admission {
  const used = usedAt.length;
  if (cooldownUntil && new Date(cooldownUntil) > now) return { ok: false, reason: "rate_limited", used, nextAt: cooldownUntil };
  if (used >= cap) return { ok: false, reason: "deferred_budget", used, nextAt: nextCapacityAt(usedAt, cap) };
  return { ok: true, used, remainingAfter: cap - used - 1 };
}

/**
 * Earliest instant at which one new request fits, assuming no other usage.
 * With `used` attempts and cap C, (used - C + 1) attempts must expire: at 202/200 the
 * THIRD-oldest must age out, not the first.
 */
export function nextCapacityAt(usedAt: string[], cap: number): string | null {
  const need = usedAt.length - cap + 1;
  if (need <= 0) return null;
  const sorted = [...usedAt].map((t) => new Date(t).getTime()).sort((a, b) => a - b);
  return new Date(sorted[need - 1] + DAY_MS).toISOString();
}

/** Legacy usage rows (before the attempt ledger) recorded one row per event; `retries`
 *  counts extra physical calls made for that row. Physical = 1 + retries. Estimated. */
export function legacyPhysical(rows: { at: string; retries: number }[]): string[] {
  return rows.flatMap((r) => Array.from({ length: 1 + Math.max(0, r.retries) }, () => r.at));
}

/** Retry policy for one event: never for config errors, never past the budget, never after a timeout
 *  (the provider may have processed it). One correction for a schema failure; one retry for a 5xx. */
export function retryDecision(prev: { category: AttemptCategory }, attemptsSoFar: number): "retry" | "stop" {
  if (attemptsSoFar >= 2) return "stop";
  return prev.category === "invalid_output" || prev.category === "server_error" ? "retry" : "stop";
}

export type AttemptCategory = "ok" | "invalid_output" | "rate_limited" | "config_error" | "server_error" | "timeout" | "network" | "unknown";

export function categorize(r: { ok: boolean; status?: number; error?: string; parsed: boolean }): AttemptCategory {
  if (r.ok && r.parsed) return "ok";
  if (r.status === 429) return "rate_limited";
  if (r.status && [400, 401, 403, 404].includes(r.status)) return "config_error";
  if (r.status && r.status >= 500) return "server_error";
  if (r.error === "TimeoutError" || r.error === "AbortError") return "timeout";
  if (r.status === undefined && r.error && !r.error.startsWith("unparseable")) return "network";
  if (r.status && r.status >= 200 && r.status < 300) return "invalid_output";
  return "unknown";
}

/** Retry-After header (seconds or HTTP date) → absolute time; default 60 s, max 1 h. */
export function cooldownFrom(retryAfter: string | null, now: Date): string {
  let ms = 60_000;
  if (retryAfter) {
    const s = Number(retryAfter);
    if (Number.isFinite(s)) ms = s * 1000;
    else if (!Number.isNaN(Date.parse(retryAfter))) ms = Date.parse(retryAfter) - now.getTime();
  }
  return new Date(now.getTime() + Math.min(Math.max(ms, 1000), 3600_000)).toISOString();
}
