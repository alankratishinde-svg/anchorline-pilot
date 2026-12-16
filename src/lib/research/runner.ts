// Research pass control flow, separated from I/O. Every model request goes through
// deps.reserve → deps.dispatch → deps.finalize, one physical request each.
import { retryDecision, type AttemptCategory } from "./budget";

export type Outcome = "completed" | "deferred_budget" | "deferred_time" | "no_eligible_work" | "rate_limited" | "failed";
export type Ev = { id: number };
export type Pre = { ok: true } | { ok: false; status: "expired" | "ineligible" | "duplicate" | "deferred"; reason: string };
export type Call = { category: AttemptCategory; output: unknown };
export type Check = { kind: "valid"; verdict: unknown } | { kind: "schema_invalid"; error: string };

export const RESEARCH = { minCallMs: 10_000, maxEvents: 4, maxTechFailures: 3 };

export type RunResult = { outcome: Outcome; note: string; attempts: number; scored: number; technical: number; screened: Record<string, number>; nextAt: string | null };

export async function runResearch(d: {
  timeLeft: () => number;
  claim: (exclude: number[]) => Promise<Ev | null>;      // atomic: one worker per event; never re-claims this pass's events
  release: (e: Ev, reason: string) => Promise<void>;     // back to the queue, unchanged
  screen: (e: Ev) => Promise<Pre>;                       // cheap checks, no model call
  markScreened: (e: Ev, p: Exclude<Pre, { ok: true }>) => Promise<void>;
  reserve: (e: Ev, seq: number, purpose: string) => Promise<{ ok: true; attemptId: string } | { ok: false; reason: "deferred_budget" | "rate_limited"; nextAt: string | null }>;
  dispatch: (e: Ev, correction?: string) => Promise<Call>;
  finalize: (e: Ev, attemptId: string, call: Call, validation: string | null) => Promise<void>;
  check: (e: Ev, output: unknown) => Check;
  decide: (e: Ev, verdict: unknown) => Promise<void>;     // one final decision per event
  unscored: (e: Ev, code: "INVALID_OUTPUT" | "MODEL_FAILURE", detail: string) => Promise<void>;
  techFailure: (e: Ev, detail: string) => Promise<number>; // returns failures so far for this event
}): Promise<RunResult> {
  const seen: number[] = [];
  const r: RunResult = { outcome: "no_eligible_work", note: "", attempts: 0, scored: 0, technical: 0, screened: {}, nextAt: null };
  for (let n = 0; n < RESEARCH.maxEvents; n++) {
    if (d.timeLeft() < RESEARCH.minCallMs) { r.outcome = r.scored || r.technical ? "completed" : "deferred_time"; break; }
    const e = await d.claim(seen);
    if (!e) break;
    seen.push(e.id);
    const pre = await d.screen(e);
    if (!pre.ok) {
      if (pre.status === "deferred") { await d.release(e, pre.reason); r.screened.deferred = (r.screened.deferred ?? 0) + 1; continue; }
      await d.markScreened(e, pre);
      r.screened[pre.status] = (r.screened[pre.status] ?? 0) + 1;
      continue;
    }
    let correction: string | undefined;
    for (let seq = 1; seq <= 2; seq++) {
      if (seq > 1 && d.timeLeft() < RESEARCH.minCallMs) { await d.unscored(e, "INVALID_OUTPUT", `${correction}; no time for a correction`); r.technical++; break; }
      const res = await d.reserve(e, seq, correction ? "correction" : seq > 1 ? "retry" : "analysis");
      if (!res.ok) {
        // Out of budget or cooling down: the event goes back untouched; nothing was sent.
        if (seq > 1 && correction) { await d.unscored(e, "INVALID_OUTPUT", `${correction}; no budget for a correction`); r.technical++; }
        else await d.release(e, res.reason);
        r.outcome = res.reason; r.nextAt = res.nextAt;
        r.note = res.reason === "deferred_budget" ? "rolling model limit reached" : "provider asked us to wait";
        return r;
      }
      r.attempts++;
      const call = await d.dispatch(e, correction);
      if (call.category === "ok") {
        const c = d.check(e, call.output);
        if (c.kind === "valid") { await d.finalize(e, res.attemptId, call, "valid"); await d.decide(e, c.verdict); r.scored++; break; }
        await d.finalize(e, res.attemptId, { ...call, category: "invalid_output" }, `schema_invalid:${c.error}`);
        if (retryDecision({ category: "invalid_output" }, seq) === "retry") { correction = c.error; continue; }
        await d.unscored(e, "INVALID_OUTPUT", c.error); r.technical++; break;
      }
      await d.finalize(e, res.attemptId, call, null);
      if (call.category === "config_error") { await d.release(e, "model configuration error"); r.outcome = "failed"; r.note = "model configuration error"; return r; }
      if (call.category === "rate_limited") { await d.release(e, "provider 429"); r.outcome = "rate_limited"; r.note = "provider asked us to wait"; return r; }
      if (call.category === "server_error" && retryDecision(call, seq) === "retry") continue;
      // Timeout, network, unknown or repeated 5xx: slot consumed, no blind retry; bounded aging.
      const fails = await d.techFailure(e, call.category);
      if (fails >= RESEARCH.maxTechFailures) { await d.unscored(e, "MODEL_FAILURE", `${fails} technical failures (${call.category})`); r.technical++; }
      else await d.release(e, call.category);
      break;
    }
  }
  if (r.outcome === "no_eligible_work" && (r.scored || r.technical)) r.outcome = "completed";
  r.note ||= `${r.scored} scored, ${r.technical} unscored technical, ${r.attempts} request(s)`;
  return r;
}
