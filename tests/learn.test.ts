import { describe, it, expect } from "vitest";
import { updatedWeight, reward, score } from "@/lib/learning";
import { replayWeights, influence, evidenceBand, wilson, counterfactual, impactCounts, healthChecks, learningStatus, summarize, magnitudeReward, sourceStats, type DecisionRow, type ReviewRow, type VersionRow, type SourceRow, type CycleRow } from "@/lib/learn/analytics";

describe("production formula (unchanged; verified)", () => {
  it("0.75 then three losses → 0.6667, 0.6000, 0.5455", () => expect(replayWeights(0.75, [0, 0, 0])).toEqual([0.6667, 0.6, 0.5455]));
  it("wins, mixed, flat, bounds and rounding", () => {
    expect(updatedWeight(0.75, [], 1)).toBe(0.7778);
    expect(updatedWeight(0.75, [], 0.5)).toBe(0.7222);
    expect(replayWeights(0.75, [1, 0, 1])).toEqual([0.7778, 0.7, 0.7273]);
    expect(updatedWeight(0.98, Array(40).fill(1), 1)).toBeLessThanOrEqual(0.98);
    expect(updatedWeight(0.25, Array(40).fill(0), 0)).toBeGreaterThanOrEqual(0.25);
    expect(reward(0)).toBe(0.5);
  });
  it("no outcomes → no replayed points; prior influence 100%", () => {
    expect(replayWeights(0.75, [])).toEqual([]);
    expect(influence(0)).toEqual({ prior: 1, observed: 0 });
    expect(influence(8).prior).toBe(0.5);
  });
  it("evidence bands are display only; win-rate interval excludes flats", () => {
    expect(evidenceBand(0)).toBe("No completed outcomes");
    expect(evidenceBand(1)).toBe("Early evidence");
    expect(wilson(0, 0)).toBeNull();
    expect(wilson(1, 0)!.n).toBe(1);
  });
});

const dec = (over: Partial<DecisionRow>): DecisionRow => ({ id: 1, event_id: 1, created_at: "2026-12-16T15:00:00Z", action: "consider", skip_code: null, score: 0.75, source_weight: 0.75, source_version_id: 2, source_id: "s", memo: { materiality: 2, directness: 2, timing: 2, horizonSessions: 1 }, ...over });

describe("decision impact (counterfactual)", () => {
  it("original eligible, adaptive below threshold → became ineligible", () => {
    const r = counterfactual(dec({ action: "skip", skip_code: "BELOW_THRESHOLD", source_weight: 0.6, score: 0.6 }), 0.75);
    expect([r.original, r.actual, r.impact]).toEqual([0.75, 0.6, "became_ineligible"]);
  });
  it("original ineligible, adaptive eligible → became eligible", () => {
    const r = counterfactual(dec({ source_weight: 0.8, score: 0.6667, memo: { materiality: 2, directness: 2, timing: 1, horizonSessions: 1 } }), 0.75);
    expect(r.original).toBe(0.625);
    expect(r.impact).toBe("became_eligible");
  });
  it("both eligible / both ineligible / exact threshold", () => {
    expect(counterfactual(dec({}), 0.75).impact).toBe("eligible_both");
    expect(counterfactual(dec({ action: "skip", skip_code: "BELOW_THRESHOLD", score: 0.625, memo: { materiality: 2, directness: 2, timing: 1 } }), 0.75).impact).toBe("ineligible_both");
    expect(score(2, 2, 2, 0.65)).toBe(0.65);
    expect(counterfactual(dec({ source_weight: 0.65, score: 0.65 }), 0.75).impact).toBe("score_changed_same_eligibility");
  });
  it("independent validation failure is never attributed to learning", () => {
    expect(counterfactual(dec({ action: "skip", skip_code: "NOT_POSITIVE", source_weight: 0.6 }), 0.75).impact).toBe("score_changed_same_eligibility");
    expect(counterfactual(dec({ action: "skip", skip_code: "FABRICATED_NUMBER" }), 0.75).impact).toBe("ineligible_both");
  });
  it("multi-session horizon flip is undecidable (remaining sessions not stored)", () => {
    expect(counterfactual(dec({ action: "skip", skip_code: "BELOW_THRESHOLD", source_weight: 0.6, memo: { materiality: 2, directness: 2, timing: 2, horizonSessions: 3 } }), 0.75).impact).toBe("insufficient_evidence");
  });
  it("technical failures and missing evidence are separated", () => {
    expect(counterfactual(dec({ action: "skip", skip_code: "INVALID_OUTPUT", memo: null }), 0.75).impact).toBe("unscored_technical");
    expect(counterfactual(dec({ memo: {} }), 0.75).impact).toBe("insufficient_evidence");
  });
  it("uses the weight recorded at decision time, never a later one", () => {
    const r = counterfactual(dec({ source_weight: 0.75 }), 0.75);
    expect(r.actual).toBe(r.original);
  });
  it("counts are mutually exclusive", () => {
    const c = impactCounts([{ impact: "eligible_both" }, { impact: "became_eligible" }, { impact: "became_eligible" }]);
    expect(Object.values(c).reduce((a, b) => a + b, 0)).toBe(3);
  });
});

const src: SourceRow[] = [{ id: "s", kind: "reporting", publisher: "Wire", initial_weight: 0.75 }];
const v0: VersionRow = { id: 2, source_id: "s", weight: 0.75, n: 0, prior_version: null, cycle_id: null, created_at: "2026-12-14T00:00:00Z", note: "initial prior" };
const rv = (cycle: number, prior: number, next: number, rwd: number, at: string, id = cycle): ReviewRow => ({ id, cycle_id: cycle, source_id: "s", prior_weight: prior, new_weight: next, n_after: 1, reward: rwd, net_pnl: rwd === 1 ? 10 : rwd === 0 ? -10 : 0, exit_cause: "deadline", confounders: "forced exit at deadline; tiny sample", created_at: at });
const cy = (id: number, state = "closed"): CycleRow => ({ id, symbol: "FIXT", state, closed_at: state === "closed" ? "2026-12-17T20:00:00Z" : null, realized_pnl: -10, decision_id: 1, first_fill_at: "2026-12-15T15:00:00Z", exit_cause: "deadline" });

describe("learning integrity checks", () => {
  it("zero closed trades: healthy and awaiting, not a failure", () => {
    const checks = healthChecks(src, [v0], [], [cy(1, "open")], [dec({})]);
    expect(checks.every((c) => c.ok !== false)).toBe(true);
    expect(learningStatus(checks, [], [], false)).toBe("Awaiting first closed trade");
  });
  it("closed cycle with no review is flagged; open positions never trigger learning", () => {
    const checks = healthChecks(src, [v0], [], [cy(1)], []);
    expect(checks.find((c) => c.key === "closure")!.ok).toBe(false);
  });
  it("duplicate reviews and missing versions are detected", () => {
    const r = rv(1, 0.75, 0.6667, 0, "2026-12-17T20:01:00Z");
    const checks = healthChecks(src, [v0], [r, { ...r, id: 99 }], [cy(1)], []);
    expect(checks.find((c) => c.key === "closure")!.ok).toBe(false);
    expect(checks.find((c) => c.key === "version")!.ok).toBe(false);
  });
  it("continuity and formula match for a valid two-loss history; broken values flagged", () => {
    const v1 = { ...v0, id: 4, weight: 0.6667, n: 1, prior_version: 2, cycle_id: 1, created_at: "2026-12-17T20:01:00Z" };
    const v2 = { ...v0, id: 5, weight: 0.6, n: 2, prior_version: 4, cycle_id: 2, created_at: "2026-12-18T20:01:00Z" };
    const good = [rv(1, 0.75, 0.6667, 0, "2026-12-17T20:01:00Z"), rv(2, 0.6667, 0.6, 0, "2026-12-18T20:01:00Z")];
    expect(healthChecks(src, [v0, v1, v2], good, [cy(1), cy(2)], []).every((c) => c.ok)).toBe(true);
    const bad = [good[0], { ...good[1], prior_weight: 0.7, new_weight: 0.61 }];
    const c = healthChecks(src, [v0, v1, v2], bad, [cy(1), cy(2)], []);
    expect(c.find((x) => x.key === "continuity")!.ok).toBe(false);
    expect(c.find((x) => x.key === "formula")!.ok).toBe(false);
  });
  it("one closed cycle counts once in source stats regardless of fills", () => {
    const s = sourceStats(src, [v0], [rv(1, 0.75, 0.6667, 0, "2026-12-17T20:01:00Z")], [dec({})]);
    expect([s[0].outcomes, s[0].losses, s[0].winRate]).toEqual([1, 1, 0]);
  });
  it("zero outcomes → win rate unavailable (null), not zero", () => {
    expect(sourceStats(src, [v0], [], [])[0].winRate).toBeNull();
  });
});

describe("summary and shadow analytics", () => {
  it("zero-data summary is the ready state with open positions", () => {
    const lines = summarize({ reviews: [], closedInPeriod: 0, openPositions: 4, impacts: impactCounts([]), laterDecisions: 0, sourceName: () => "Wire" });
    expect(lines[0]).toMatch(/Learning is ready/);
    expect(lines[1]).toMatch(/4 open positions/);
  });
  it("loss summary names the source, both weights and the sample limit", () => {
    const lines = summarize({ reviews: [{ ...rv(1, 0.75, 0.6667, 0, "x"), n_after: 1 }], closedInPeriod: 1, openPositions: 0, impacts: impactCounts([]), laterDecisions: 0, sourceName: () => "Wire" });
    expect(lines.join(" ")).toMatch(/reduced its weight from 75.00% to 66.67%/);
    expect(lines.join(" ")).toMatch(/insufficient to establish a reliable pattern/);
  });
  it("magnitude reward is bounded and unconfigured without an approved scale", () => {
    expect(magnitudeReward(10, 5000, null)).toBeNull();
    const r = magnitudeReward(-5000, 5000, 0.02)!;
    expect(r).toBeGreaterThanOrEqual(0);
    expect(magnitudeReward(5000, 5000, 0.02)!).toBeLessThanOrEqual(1);
  });
});
