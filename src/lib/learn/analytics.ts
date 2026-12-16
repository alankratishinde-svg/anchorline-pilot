// Read-only learning analytics. PURE functions over recorded rows.
// The production formula lives in ../learning.ts and is only CALLED here, never re-implemented.
// Nothing in this folder is imported by the trading engine.
import { updatedWeight, reward, score, THRESHOLD } from "../learning";

export type SourceRow = { id: string; kind: string; publisher: string; initial_weight: number };
export type VersionRow = { id: number; source_id: string; weight: number; n: number; prior_version: number | null; cycle_id: number | null; created_at: string; note: string | null };
export type ReviewRow = { id: number; cycle_id: number; source_id: string; prior_weight: number; new_weight: number; n_after: number; reward: number; net_pnl: number; exit_cause: string | null; confounders: string | null; created_at: string };
export type CycleRow = { id: number; symbol: string; state: string; closed_at: string | null; realized_pnl: number | null; decision_id: number; first_fill_at: string | null; exit_cause: string | null };
export type DecisionRow = { id: number; event_id: number; created_at: string; action: string; skip_code: string | null; score: number | null; source_weight: number | null; source_version_id: number | null; memo: Record<string, unknown> | null; source_id: string | null };

// ---------------------------------------------------------------------------
// Replay of the production formula, chronologically, from recorded rewards.
export function replayWeights(initial: number, rewards: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < rewards.length; i++) out.push(updatedWeight(initial, rewards.slice(0, i), rewards[i]));
  return out;
}

/** Relative contribution of prior vs observed outcomes in the existing formula. Not accuracy. */
export function influence(n: number) {
  return { prior: 8 / (8 + n), observed: n / (8 + n) };
}

export type Evidence = "No completed outcomes" | "Early evidence" | "Limited evidence" | "More observations available";
/** Display convention only; never used for eligibility. */
export function evidenceBand(n: number): Evidence {
  if (n === 0) return "No completed outcomes";
  if (n < 3) return "Early evidence";
  if (n < 8) return "Limited evidence";
  return "More observations available";
}

/** Wilson 95% interval on profitable / (profitable + losing); flat outcomes excluded and reported. */
export function wilson(wins: number, losses: number): { low: number; high: number; n: number } | null {
  const n = wins + losses;
  if (n === 0) return null;
  const z = 1.96, p = wins / n;
  const den = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / den;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / den;
  return { low: Math.max(0, c - h), high: Math.min(1, c + h), n };
}

// ---------------------------------------------------------------------------
// Source table.
export function sourceStats(sources: SourceRow[], versions: VersionRow[], reviews: ReviewRow[], decisions: DecisionRow[]) {
  return sources.map((s) => {
    const rv = reviews.filter((r) => r.source_id === s.id).sort((a, b) => a.created_at.localeCompare(b.created_at));
    const vs = versions.filter((v) => v.source_id === s.id).sort((a, b) => a.id - b.id);
    const latest = vs[vs.length - 1];
    const wins = rv.filter((r) => Number(r.reward) === 1).length;
    const losses = rv.filter((r) => Number(r.reward) === 0).length;
    const flats = rv.filter((r) => Number(r.reward) === 0.5).length;
    const used = decisions.filter((d) => d.source_id === s.id);
    return {
      id: s.id, kind: s.kind, publisher: s.publisher,
      initial: Number(s.initial_weight), current: latest ? Number(latest.weight) : Number(s.initial_weight),
      changePts: ((latest ? Number(latest.weight) : Number(s.initial_weight)) - Number(s.initial_weight)) * 100,
      outcomes: rv.length, wins, losses, flats,
      winRate: wins + losses > 0 ? wins / (wins + losses) : null, // null, never 0, when there is no outcome
      interval: wilson(wins, losses),
      realized: rv.length ? rv.reduce((a, r) => a + Number(r.net_pnl), 0) : null,
      decisionsScored: used.filter((d) => d.score !== null && !isTechnical(d.skip_code)).length,
      decisionsTechnical: used.filter((d) => isTechnical(d.skip_code)).length,
      lastReviewed: rv.length ? rv[rv.length - 1].created_at : null,
      evidence: evidenceBand(rv.length),
      influence: influence(rv.length),
      history: vs.map((v) => ({ versionId: v.id, weight: Number(v.weight), at: v.created_at, n: v.n, cycleId: v.cycle_id, initial: v.cycle_id === null })),
    };
  });
}

export const isTechnical = (code: string | null) => code === "INVALID_OUTPUT" || code === "MODEL_FAILURE";

// ---------------------------------------------------------------------------
// Counterfactual: the same stored memo scored with the source's INITIAL weight vs the
// weight recorded at decision time. Mirrors validateMemo's check order:
// schema → identity → evidence → numbers → MODEL_SKIP → NOT_POSITIVE → WEAK_SIGNAL → threshold → NO_TIME.
export type Impact =
  | "eligible_both" | "ineligible_both" | "became_eligible" | "became_ineligible"
  | "score_changed_same_eligibility" | "insufficient_evidence" | "unscored_technical";

const BEFORE_THRESHOLD = new Set(["FABRICATED_EVIDENCE", "FABRICATED_NUMBER", "TICKER_CONFLICT", "MODEL_SKIP", "NOT_POSITIVE", "WEAK_SIGNAL"]);

export function counterfactual(d: DecisionRow, initialWeight: number) {
  if (isTechnical(d.skip_code)) return { impact: "unscored_technical" as Impact, original: null, actual: null, weightAtDecision: d.source_weight, initialWeight, scoreChanged: false };
  const m = d.memo ?? {};
  const dims = [m.materiality, m.directness, m.timing].map(Number);
  const w = d.source_weight === null ? null : Number(d.source_weight);
  if (w === null || dims.some((x) => !Number.isFinite(x))) return { impact: "insufficient_evidence" as Impact, original: null, actual: null, weightAtDecision: w, initialWeight, scoreChanged: false };
  const original = score(dims[0], dims[1], dims[2], initialWeight);
  const actual = score(dims[0], dims[1], dims[2], w);
  const scoreChanged = original !== actual;
  const code = d.action === "consider" ? "ELIGIBLE" : d.skip_code ?? "UNKNOWN";
  const base = { original, actual, weightAtDecision: w, initialWeight, scoreChanged };
  // Weight cannot decide the outcome when an earlier, independent check stopped it.
  if (BEFORE_THRESHOLD.has(code)) return { ...base, impact: (scoreChanged ? "score_changed_same_eligibility" : "ineligible_both") as Impact };
  const actualEligible = code === "ELIGIBLE";
  const passesActual = actual >= THRESHOLD, passesOriginal = original >= THRESHOLD;
  if (code === "NO_TIME") return { ...base, impact: (scoreChanged ? "score_changed_same_eligibility" : "ineligible_both") as Impact };
  if (code !== "ELIGIBLE" && code !== "BELOW_THRESHOLD") return { ...base, impact: "insufficient_evidence" as Impact };
  if (passesActual === passesOriginal) {
    if (scoreChanged) return { ...base, impact: "score_changed_same_eligibility" as Impact };
    return { ...base, impact: (actualEligible ? "eligible_both" : "ineligible_both") as Impact };
  }
  // Threshold flips. Below-threshold originals that would now pass still face the NO_TIME check,
  // which needs remaining sessions that were not stored: only a 1-session horizon is decidable.
  if (!passesOriginal && passesActual) return { ...base, impact: "became_eligible" as Impact };
  if (passesOriginal && !passesActual) {
    const h = Number(m.horizonSessions);
    return { ...base, impact: (h === 1 ? "became_ineligible" : "insufficient_evidence") as Impact };
  }
  return { ...base, impact: "insufficient_evidence" as Impact };
}

export function impactCounts(rows: { impact: Impact }[]) {
  const keys: Impact[] = ["eligible_both", "ineligible_both", "became_eligible", "became_ineligible", "score_changed_same_eligibility", "insufficient_evidence", "unscored_technical"];
  return Object.fromEntries(keys.map((k) => [k, rows.filter((r) => r.impact === k).length])) as Record<Impact, number>;
}

// ---------------------------------------------------------------------------
// Health checks (read-only, bounded).
export type Check = { key: string; label: string; ok: boolean | null; detail: string };
export function healthChecks(sources: SourceRow[], versions: VersionRow[], reviews: ReviewRow[], cycles: CycleRow[], decisions: DecisionRow[]): Check[] {
  const closed = cycles.filter((c) => c.state === "closed");
  const byCycle = new Map<number, number>();
  for (const r of reviews) byCycle.set(r.cycle_id, (byCycle.get(r.cycle_id) ?? 0) + 1);
  const missing = closed.filter((c) => !byCycle.has(c.id)).map((c) => c.id);
  const dupes = [...byCycle.entries()].filter(([, n]) => n > 1).map(([id]) => id);
  const noVersion = reviews.filter((r) => !versions.some((v) => v.cycle_id === r.cycle_id && v.source_id === r.source_id)).map((r) => r.cycle_id);
  const continuity: number[] = [];
  const formula: number[] = [];
  for (const s of sources) {
    const rv = reviews.filter((r) => r.source_id === s.id).sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id);
    let prev = Number(s.initial_weight);
    const replay = replayWeights(Number(s.initial_weight), rv.map((r) => Number(r.reward)));
    rv.forEach((r, i) => {
      if (Math.abs(Number(r.prior_weight) - prev) > 1e-4) continuity.push(r.cycle_id);
      if (Math.abs(Number(r.new_weight) - replay[i]) > 1e-4) formula.push(r.cycle_id);
      prev = Number(r.new_weight);
    });
  }
  // A decision should reference the source's latest version at its decision time.
  const misattributed = decisions.filter((d) => {
    if (!d.source_version_id || !d.source_id) return false;
    const before = versions.filter((v) => v.source_id === d.source_id && v.created_at <= d.created_at).sort((a, b) => a.id - b.id);
    const expected = before[before.length - 1];
    return expected ? expected.id !== d.source_version_id : false;
  }).map((d) => d.id);
  const none = closed.length === 0;
  return [
    { key: "closure", label: "Every closed trade has exactly one review", ok: missing.length === 0 && dupes.length === 0, detail: none ? "No closed trades yet; nothing to review." : missing.length ? `Review missing for cycle(s) ${missing.join(", ")}` : dupes.length ? `Duplicate reviews for cycle(s) ${dupes.join(", ")}` : `${closed.length} closed, ${reviews.length} reviewed` },
    { key: "version", label: "Every review has its source version", ok: noVersion.length === 0, detail: noVersion.length ? `No version for cycle(s) ${noVersion.join(", ")}` : reviews.length ? "All matched" : "No reviews yet" },
    { key: "continuity", label: "Each review starts from the previous weight", ok: continuity.length === 0, detail: continuity.length ? `Break at cycle(s) ${continuity.join(", ")}` : reviews.length ? "Continuous" : "No reviews yet" },
    { key: "formula", label: "Recorded weights match the production formula", ok: formula.length === 0, detail: formula.length ? `Mismatch at cycle(s) ${formula.join(", ")}` : reviews.length ? "All recomputed values match" : "No reviews yet" },
    { key: "attribution", label: "Decisions used the source version current at the time", ok: misattributed.length === 0, detail: misattributed.length ? `${misattributed.length} decision(s), e.g. #${misattributed.slice(0, 3).join(", #")}` : `${decisions.filter((d) => d.source_version_id).length} decisions checked` },
  ];
}

export type LearningStatus = "Awaiting first closed trade" | "Learning active" | "Learning recorded, awaiting subsequent decisions" | "Learning requires attention" | "Pilot complete";
export function learningStatus(checks: Check[], reviews: ReviewRow[], decisions: DecisionRow[], pilotOver: boolean): LearningStatus {
  if (checks.some((c) => c.ok === false)) return "Learning requires attention";
  if (pilotOver) return "Pilot complete";
  if (!reviews.length) return "Awaiting first closed trade";
  const last = reviews.map((r) => r.created_at).sort().pop()!;
  return decisions.some((d) => d.created_at > last && !isTechnical(d.skip_code)) ? "Learning active" : "Learning recorded, awaiting subsequent decisions";
}

// ---------------------------------------------------------------------------
// Deterministic plain-English summary for a period. No model call.
export function summarize(p: { reviews: ReviewRow[]; closedInPeriod: number; openPositions: number; impacts: Record<Impact, number>; laterDecisions: number; sourceName: (id: string) => string }): string[] {
  const out: string[] = [];
  if (!p.reviews.length) {
    out.push(p.closedInPeriod ? `${p.closedInPeriod} trade(s) closed in this period, but no source review is recorded yet.` : "Learning is ready. Source weights will update after the first position closes and its outcome is confirmed.");
    if (p.openPositions) out.push(`${p.openPositions} open position${p.openPositions === 1 ? " is" : "s are"} awaiting an outcome.`);
    return out;
  }
  out.push(`${p.reviews.length} completed trade${p.reviews.length === 1 ? "" : "s"} produced source reviews in this period.`);
  for (const r of p.reviews) {
    const dir = Number(r.new_weight) > Number(r.prior_weight) ? "raised" : Number(r.new_weight) < Number(r.prior_weight) ? "reduced" : "left";
    out.push(`A ${Number(r.net_pnl) > 0 ? "profitable" : Number(r.net_pnl) < 0 ? "losing" : "flat"} trade (cycle ${r.cycle_id}, ${Number(r.net_pnl) >= 0 ? "+" : "−"}$${Math.abs(Number(r.net_pnl)).toFixed(2)}) linked to ${p.sourceName(r.source_id)} ${dir} its weight ${dir === "left" ? "unchanged at" : "from"} ${(Number(r.prior_weight) * 100).toFixed(2)}%${dir === "left" ? "" : ` to ${(Number(r.new_weight) * 100).toFixed(2)}%`}.`);
  }
  const changed = p.impacts.became_eligible + p.impacts.became_ineligible;
  if (!p.laterDecisions) out.push("Learning has been recorded. Its impact will become measurable when new research decisions use the updated weight.");
  else if (!changed) out.push(`${p.impacts.score_changed_same_eligibility} later decision(s) received different scores; none crossed the ${THRESHOLD} eligibility threshold.`);
  else out.push(`${changed} later decision(s) changed eligibility because of the updated weight (${p.impacts.became_eligible} newly eligible, ${p.impacts.became_ineligible} newly ineligible).`);
  const n = Math.max(...p.reviews.map((r) => r.n_after));
  if (n < 8) out.push(`${n} completed outcome${n === 1 ? " is" : "s are"} insufficient to establish a reliable pattern; the prior still carries ${(influence(n).prior * 100).toFixed(0)}% of the weight.`);
  return out;
}

// ---------------------------------------------------------------------------
// Shadow: magnitude-aware reward. Bounded 0..1. Scale is NOT configured until approved.
export function magnitudeReward(netPnl: number, entryNotional: number, scale: number | null): number | null {
  if (scale === null || !(entryNotional > 0) || !(scale > 0)) return null;
  return 0.5 + 0.5 * Math.tanh(netPnl / entryNotional / scale);
}

export { reward as productionReward };
