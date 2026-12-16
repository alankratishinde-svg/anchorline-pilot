// Read-only loader for Learning & Adaptation. Bounded queries; no writes; no external calls.
// Note: source_versions/source_reviews have no env column; reviews are scoped through their
// cycle's env, and versions through reviews (initial priors are shared seed rows).
import "server-only";
import { q } from "../db";
import { etDate } from "../calendar";
import {
  sourceStats, counterfactual, impactCounts, healthChecks, learningStatus, summarize,
  type SourceRow, type VersionRow, type ReviewRow, type CycleRow, type DecisionRow,
} from "../learn/analytics";

const iso = (x: unknown) => (x ? new Date(String(x)).toISOString() : null);

export async function loadLearning(env: string, period: string) {
  const [sources, versions, reviews, cycles, decisions] = await Promise.all([
    q<SourceRow>(`select id, kind, publisher, initial_weight::float from sources order by initial_weight desc`),
    q(`select v.id, v.source_id, v.weight::float, v.n, v.prior_version, v.cycle_id, v.created_at, v.note from source_versions v
        left join cycles c on c.id=v.cycle_id where v.cycle_id is null or c.env=$1 order by v.id`, [env]),
    q(`select r.id, r.cycle_id, r.source_id, r.prior_weight::float, r.new_weight::float, r.n_after, r.reward::float, r.net_pnl::float, r.exit_cause, r.confounders, r.created_at,
         c.symbol, c.decision_id, c.first_fill_at, c.closed_at
       from source_reviews r join cycles c on c.id=r.cycle_id where c.env=$1 order by r.created_at desc limit 500`, [env]),
    q(`select id, symbol, state, closed_at, realized_pnl::float, decision_id, first_fill_at, exit_cause from cycles where env=$1`, [env]),
    q(`select d.id, d.event_id, d.created_at, d.action, d.skip_code, d.score::float, d.source_weight::float, d.source_version_id, d.memo, st.source_id, e.ticker
       from decisions d join events e on e.id=d.event_id join stories st on st.id=e.primary_story_id
       where d.env=$1 order by d.created_at desc limit 2000`, [env]),
  ]);
  const V = versions.map((v) => ({ ...v, created_at: iso(v.created_at)! })) as VersionRow[];
  const R = reviews.map((r) => ({ ...r, created_at: iso(r.created_at)! })) as (ReviewRow & { symbol: string; decision_id: number })[];
  const C = cycles.map((c) => ({ ...c, closed_at: iso(c.closed_at), first_fill_at: iso(c.first_fill_at) })) as CycleRow[];
  const D = decisions.map((d) => ({ ...d, created_at: iso(d.created_at)! })) as (DecisionRow & { ticker: string })[];

  const initialOf = new Map(sources.map((s) => [s.id, Number(s.initial_weight)]));
  const cf = D.map((d) => ({ d, ...counterfactual(d, initialOf.get(d.source_id ?? "") ?? Number(d.source_weight ?? 0)) }));
  const checks = healthChecks(sources, V, R, C, D);
  const pilotOver = Date.now() > new Date("2026-12-18T22:00:00Z").getTime();

  // Period: "today" (ET session date), "all", or a specific ET date.
  const today = etDate(new Date());
  const day = period === "all" ? null : period === "today" || !/^\d{4}-\d{2}-\d{2}$/.test(period) ? today : period;
  const inP = (t: string | null) => !day || (t ? etDate(new Date(t)) === day : false);
  const pReviews = R.filter((r) => inP(r.created_at));
  const lastReview = R.map((r) => r.created_at).sort().pop() ?? null;
  const later = lastReview ? cf.filter((x) => x.d.created_at > lastReview) : [];
  const days = [...new Set([...D.map((d) => etDate(new Date(d.created_at))), ...R.map((r) => etDate(new Date(r.created_at)))])].sort().reverse();

  return {
    period: day ?? "all", days,
    sources: sourceStats(sources, V, R, D),
    reviews: R, cycles: C,
    open: C.filter((c) => c.state === "open" || c.state === "exiting").length,
    closed: C.filter((c) => c.state === "closed").length,
    checks, status: learningStatus(checks, R, D, pilotOver),
    impacts: impactCounts(cf), counterfactuals: cf,
    summary: summarize({ reviews: pReviews, closedInPeriod: C.filter((c) => c.state === "closed" && inP(c.closed_at)).length, openPositions: C.filter((c) => c.state === "open" || c.state === "exiting").length, impacts: impactCounts(later), laterDecisions: later.filter((x) => x.impact !== "unscored_technical").length, sourceName: (id) => sources.find((s) => s.id === id)?.publisher ?? id }),
    freshness: {
      lastClosure: C.map((c) => c.closed_at).filter(Boolean).sort().pop() ?? null,
      lastReview,
      lastWeightChange: R.filter((r) => r.new_weight !== r.prior_weight).map((r) => r.created_at).sort().pop() ?? null,
      lastDecisionOnUpdated: lastReview ? D.filter((d) => d.created_at > lastReview).map((d) => d.created_at).sort().pop() ?? null : null,
      decisionsChecked: D.length,
    },
    publishers: [...new Set(D.map((d) => d.source_id))].filter(Boolean),
  };
}

/** Per-decision explanation for the Decisions page. */
export async function decisionLearning(env: string, decisionId: number) {
  const r = await q(`select d.id, d.event_id, d.created_at, d.action, d.skip_code, d.score::float, d.source_weight::float, d.source_version_id, d.memo, st.source_id, s.initial_weight::float, s.publisher, v.cycle_id, v.n
    from decisions d join events e on e.id=d.event_id join stories st on st.id=e.primary_story_id join sources s on s.id=st.source_id
    left join source_versions v on v.id=d.source_version_id where d.id=$1 and d.env=$2`, [decisionId, env]);
  if (!r[0]) return null;
  const d = { ...r[0], created_at: iso(r[0].created_at)! } as DecisionRow & { initial_weight: number; publisher: string; cycle_id: number | null; n: number };
  return { ...counterfactual(d, Number(d.initial_weight)), publisher: d.publisher, versionId: d.source_version_id, versionCycle: d.cycle_id, outcomesBefore: d.n };
}
