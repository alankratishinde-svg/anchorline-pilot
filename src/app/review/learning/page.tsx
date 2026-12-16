import Link from "next/link";
import { requireRole } from "@/lib/auth";
import { appEnv } from "@/lib/config";
import { q } from "@/lib/db";
import { Shell } from "@/components/Shell";
import { LearningSimulator } from "@/components/LearningSimulator";
import { loadLearning } from "@/lib/views/learning";
import { THRESHOLD } from "@/lib/learning";
import { both, signedUsd } from "@/lib/format";

const pct = (w: number | null | undefined) => (w === null || w === undefined ? "—" : `${(w * 100).toFixed(2)}%`);
const IMPACT: Record<string, string> = {
  eligible_both: "Eligible under both", ineligible_both: "Ineligible under both", became_eligible: "Became eligible through learning",
  became_ineligible: "Became ineligible through learning", score_changed_same_eligibility: "Score changed, eligibility unchanged",
  insufficient_evidence: "Insufficient evidence to determine", unscored_technical: "Unscored technical outcome",
};

export default async function Learning({ searchParams }: PageProps<"/review/learning">) {
  const user = await requireRole(["reviewer"], "/review/learning");
  const sp = await searchParams;
  const env = appEnv();
  const period = typeof sp.period === "string" ? sp.period : "all";
  let L: Awaited<ReturnType<typeof loadLearning>>;
  try { L = await loadLearning(env, period); } catch {
    return <Shell user={user} path="/review/learning"><h1>Learning &amp; Adaptation</h1><div className="warnline" role="alert"><span>Learning data is unavailable right now. Trading, exits and reports are unaffected; this page only reads records.</span></div></Shell>;
  }
  const cycleId = typeof sp.cycle === "string" && /^\d+$/.test(sp.cycle) ? Number(sp.cycle) : (L.reviews[0]?.cycle_id ?? L.cycles.find((c) => c.state !== "void")?.id ?? null);
  const loop = cycleId ? await loopFor(env, cycleId) : null;
  const srcFilter = typeof sp.source === "string" ? sp.source : "";
  const outFilter = typeof sp.outcome === "string" ? sp.outcome : "";
  const journal = L.reviews.filter((r) => (!srcFilter || r.source_id === srcFilter) && (!outFilter || (outFilter === "profit" ? r.reward === 1 : outFilter === "loss" ? r.reward === 0 : outFilter === "flat" ? r.reward === 0.5 : outFilter === "forced" ? (r.exit_cause ?? "") === "deadline" : true)));
  const example = L.counterfactuals.find((x) => x.impact === "became_eligible" || x.impact === "became_ineligible") ?? L.counterfactuals.find((x) => x.impact === "score_changed_same_eligibility");
  const reviewedSources = L.sources.filter((s) => s.outcomes > 0);
  const changedSources = L.sources.filter((s) => Math.abs(s.changePts) > 1e-6);
  const influenced = L.impacts.became_eligible + L.impacts.became_ineligible;
  const evaluated = L.counterfactuals.filter((x) => x.impact !== "unscored_technical" && x.impact !== "insufficient_evidence");
  const sameAndConsider = evaluated.filter((x) => x.impact === "score_changed_same_eligibility" && x.d.action === "consider").length;
  const origEligible = L.impacts.eligible_both + L.impacts.became_ineligible + sameAndConsider;
  const adaptEligible = L.impacts.eligible_both + L.impacts.became_eligible + sameAndConsider;

  return (
    <Shell user={user} path="/review/learning">
      <div className="eyebrow">Karthik · learning and adaptation</div>
      <h1>Learning &amp; Adaptation</h1>
      <p className="lede">How completed trades influence the evidence Anchorline trusts in future decisions. Adaptive source weighting changes a number in the scoring rule; the language model itself is never retrained.</p>

      {/* A — overview */}
      <section className="block" aria-labelledby="ov">
        <h2 id="ov" className="sr-only">Learning overview</h2>
        <div className="grid cols-4">
          <div className="stat"><div className="k">Learning status</div><div className="v" style={{ fontSize: 20 }}>{L.status}</div><div className="s">Pipeline checks: {L.checks.every((c) => c.ok !== false) ? "consistent" : "attention needed"}</div></div>
          <div className="stat"><div className="k">Completed learning cycles</div><div className="v">{L.reviews.length}</div><div className="s">{L.closed} closed · {L.reviews.length} reviewed · {Math.max(0, L.closed - L.reviews.length)} pending · {L.open} open</div></div>
          <div className="stat"><div className="k">Sources updated</div><div className="v">{changedSources.length} of {L.sources.length}</div><div className="s">{reviewedSources.length} reviewed · {L.sources.length - changedSources.length} at initial weight</div></div>
          <div className="stat"><div className="k">Decisions influenced</div><div className="v">{influenced}</div><div className="s">{L.impacts.became_eligible} newly eligible · {L.impacts.became_ineligible} newly ineligible · {L.impacts.score_changed_same_eligibility} score only · {L.impacts.insufficient_evidence} undeterminable</div></div>
        </div>
        <p className="small" style={{ marginTop: 10 }}>Latest learning event: {L.reviews[0] ? <>{both(L.reviews[0].created_at)} · {L.reviews[0].symbol} · {L.sources.find((s) => s.id === L.reviews[0].source_id)?.publisher}</> : "none yet (initial seed weights are not learning events)"}.</p>
        <p className="small muted">Attribution note: every stored story is currently attributed to one source ({L.publishers.map((p) => L.sources.find((s) => s.id === p)?.publisher ?? p).join(", ")}), so learning adjusts that source&apos;s single weight. SEC and issuer sources are seeded but have no ingest adapter.</p>
      </section>

      {/* B — summary */}
      <section className="block" aria-labelledby="today">
        <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "end" }}>
          <h2 id="today">What the AI learned {L.period === "all" ? "during the pilot" : `on ${L.period} (ET session date)`}</h2>
          <form className="filters" method="get" style={{ margin: 0 }}>
            <label>Period<select name="period" defaultValue={period}><option value="all">Entire pilot</option><option value="today">Today</option>{L.days.map((d) => <option key={d} value={d}>{d}</option>)}</select></label>
            <button className="btn ghost" type="submit">Show</button>
          </form>
        </div>
        <div className="memo" style={{ marginTop: 10 }}>{L.summary.map((s, i) => <p key={i}>{s}</p>)}</div>
        <p className="source">Generated from recorded reviews and decisions; no model call.</p>
      </section>

      {/* C — feedback loop */}
      <section className="block" aria-labelledby="loop">
        <h2 id="loop">The feedback loop, traced through a real trade</h2>
        <form className="filters" method="get">
          <input type="hidden" name="period" value={period} />
          <label>Trade cycle<select name="cycle" defaultValue={cycleId ?? ""}>{L.cycles.filter((c) => c.state !== "void").map((c) => <option key={c.id} value={c.id}>{c.symbol} · cycle {c.id} · {c.state}</option>)}</select></label>
          <button className="btn ghost" type="submit">Trace</button>
        </form>
        {!loop ? <p className="muted">No trade cycle recorded yet.</p> : (
          <ol className="trail loop">{loop.map((s, i) => (
            <li key={i} className={s.state === "Completed" ? "done" : "pending"}>
              <details open={s.state !== "Completed" && loop.findIndex((x) => x.state !== "Completed") === i}>
                <summary><span style={{ minWidth: 190 }}>{s.label}</span><span className="small"><strong>{s.state}</strong>{s.at ? ` · ${both(s.at)}` : ""}</span></summary>
                <div className="step-body">{s.detail}{s.href && <> · {s.href.startsWith("http") ? <a href={s.href} target="_blank" rel="noopener noreferrer">Original article</a> : <Link href={s.href}>Open record</Link>}</>}</div>
              </details>
            </li>))}</ol>
        )}
      </section>

      {/* F — signature */}
      <section className="block" aria-labelledby="changed">
        <h2 id="changed">What changed because of learning?</h2>
        <p className="small muted">Each scored decision is re-scored with its source&apos;s initial weight and compared with the weight recorded when it was made. Every other input is held fixed; checks that stop a memo before the threshold are respected; no model is re-run and no later weight is used.</p>
        <div className="grid cols-2" style={{ marginTop: 10 }}>
          <table className="records">
            <thead><tr><th>Outcome ({L.counterfactuals.length} decisions)</th><th className="n">Count</th></tr></thead>
            <tbody>{Object.entries(IMPACT).map(([k, label]) => <tr key={k}><td data-label="Outcome">{label}</td><td data-label="Count" className="n">{L.impacts[k as keyof typeof L.impacts]}</td></tr>)}</tbody>
          </table>
          <div className="panel">
            {example ? <>
              <h3>{IMPACT[example.impact]} · decision {example.d.id}</h3>
              <div className="kv-row"><span>Original weight → weight at decision</span><span>{pct(example.initialWeight)} → {pct(example.weightAtDecision)}</span></div>
              <div className="kv-row"><span>Materiality / directness / timing</span><span>{String(example.d.memo?.materiality)}/2 · {String(example.d.memo?.directness)}/2 · {String(example.d.memo?.timing)}/2</span></div>
              <div className="kv-row"><span>Original score → adaptive score</span><span>{example.original?.toFixed(4)} → {example.actual?.toFixed(4)}</span></div>
              <div className="kv-row"><span>Threshold</span><span>{THRESHOLD.toFixed(4)}</span></div>
              <p className="small"><Link href={`/review/decisions/${example.d.id}`}>Follow it back: decision → source version → review → closed trade</Link></p>
            </> : <p><strong>No decision has changed yet.</strong> All {L.counterfactuals.length} recorded decisions used their source&apos;s initial weight, because no trade has closed. A changed research verdict would not by itself prove a trade would have executed.</p>}
          </div>
        </div>
      </section>

      {/* D + E — sources and history */}
      <section className="block" aria-labelledby="src">
        <h2 id="src">Source reliability</h2>
        <table className="records">
          <thead><tr><th>Source</th><th className="n">Initial</th><th className="n">Current</th><th className="n">Change</th><th className="n">Outcomes (W/L/F)</th><th className="n">Win rate</th><th className="n">Realized</th><th className="n">Decisions scored</th><th>Evidence</th></tr></thead>
          <tbody>{L.sources.map((s) => (
            <tr key={s.id}>
              <td data-label="Source">{s.publisher}<div className="small muted">{s.kind}{s.decisionsTechnical ? ` · ${s.decisionsTechnical} unscored technical` : ""}</div></td>
              <td data-label="Initial" className="n">{pct(s.initial)}</td>
              <td data-label="Current" className="n">{pct(s.current)}</td>
              <td data-label="Change" className="n">{s.changePts === 0 ? "±0.00 pts" : `${s.changePts > 0 ? "+" : "−"}${Math.abs(s.changePts).toFixed(2)} pts`}</td>
              <td data-label="Outcomes" className="n">{s.outcomes} ({s.wins}/{s.losses}/{s.flats})</td>
              <td data-label="Win rate" className="n">{s.winRate === null ? "Unavailable" : `${(s.winRate * 100).toFixed(0)}%`}{s.interval ? <div className="small muted">95% {(s.interval.low * 100).toFixed(0)}–{(s.interval.high * 100).toFixed(0)}%, n={s.interval.n}</div> : null}</td>
              <td data-label="Realized" className="n">{s.realized === null ? "—" : signedUsd(s.realized)}</td>
              <td data-label="Decisions" className="n">{s.decisionsScored}</td>
              <td data-label="Evidence">{s.evidence}<div className="small muted">prior {(s.influence.prior * 100).toFixed(0)}% · outcomes {(s.influence.observed * 100).toFixed(0)}%</div></td>
            </tr>))}</tbody>
        </table>
        <details style={{ marginTop: 10 }}><summary>How source learning works</summary>
          <div className="step-body">
            <p>After each confirmed closed trade, its primary source gets a reward: 1 if profitable, 0 if a loss, 0.5 if flat. The new weight = (8 × initial weight + sum of rewards) ÷ (8 + number of outcomes), kept between 0.25 and 0.98 and rounded to 4 decimals. The 8 acts as eight prior observations, so one trade moves a weight only modestly.</p>
            <p>The research score = (materiality + directness + timing) ÷ 6 × source weight; {THRESHOLD} is the entry bar. A weight measures how useful a source has been for 1–3 session trades, not whether its reporting is accurate, and it is not a probability of profit.</p>
          </div>
        </details>
        <h3 style={{ marginTop: 18 }}>Weight history</h3>
        {L.sources.map((s) => <StepChart key={s.id} name={s.publisher} points={s.history} />)}
      </section>

      {/* G — journal */}
      <section className="block" aria-labelledby="journal">
        <h2 id="journal">Learning journal</h2>
        <form className="filters" method="get">
          <input type="hidden" name="period" value={period} />
          <label>Source<select name="source" defaultValue={srcFilter}><option value="">All</option>{L.sources.map((s) => <option key={s.id} value={s.id}>{s.publisher}</option>)}</select></label>
          <label>Outcome<select name="outcome" defaultValue={outFilter}><option value="">All</option><option value="profit">Profitable</option><option value="loss">Losing</option><option value="flat">Flat</option><option value="forced">Forced (deadline) exit</option></select></label>
          <button className="btn ghost" type="submit">Filter</button>
        </form>
        {journal.length === 0 ? <p className="muted">{L.reviews.length ? "No entries match these filters." : `No learning events yet. ${L.open} open position${L.open === 1 ? "" : "s"} will create the first entries when they close.`}</p> :
          <table className="records">
            <thead><tr><th>When</th><th>Trade</th><th className="n">Net P&amp;L</th><th>Exit</th><th className="n">Reward</th><th className="n">Weight</th><th>Why</th></tr></thead>
            <tbody>{journal.map((r) => (
              <tr key={r.id}>
                <td data-label="When">{both(r.created_at)}</td>
                <td data-label="Trade"><Link href={`/review/trades/${r.cycle_id}?view=now`}>{r.symbol} · cycle {r.cycle_id}</Link></td>
                <td data-label="Net P&L" className="n">{signedUsd(r.net_pnl)}</td>
                <td data-label="Exit">{r.exit_cause ?? "—"}</td>
                <td data-label="Reward" className="n">{r.reward}</td>
                <td data-label="Weight" className="n">{pct(r.prior_weight)} → {pct(r.new_weight)}<div className="small muted">n = {r.n_after}</div></td>
                <td data-label="Why" className="small">{r.reward === 1 ? "Profitable outcome raises the source's weight." : r.reward === 0 ? "Losing outcome lowers the source's weight." : "Flat outcome pulls the weight toward 0.5."}{r.confounders ? ` Confounders: ${r.confounders}.` : ""}</td>
              </tr>))}</tbody>
          </table>}
      </section>

      {/* Health */}
      <section className="block" aria-labelledby="health">
        <h2 id="health">Learning health</h2>
        <table className="health"><thead><tr><th>Check</th><th>Result</th><th>Detail</th></tr></thead>
          <tbody>{L.checks.map((c) => <tr key={c.key}><td data-label="Check">{c.label}</td><td data-label="Result"><span className={`status ${c.ok === false ? "bad" : "ok"}`}>{c.ok === false ? "Inconsistent" : "Consistent"}</span></td><td data-label="Detail" className="small">{c.detail}</td></tr>)}</tbody></table>
        <p className="small muted" style={{ marginTop: 6 }}>Last closure {both(L.freshness.lastClosure)} · last review {both(L.freshness.lastReview)} · last weight change {both(L.freshness.lastWeightChange)} · last decision after an update {both(L.freshness.lastDecisionOnUpdated)}. Read-only; nothing is repaired automatically.</p>
      </section>

      {/* Simulator */}
      <section className="block" aria-labelledby="sim">
        <h2 id="sim">Explore how learning works</h2>
        <LearningSimulator sources={[...L.sources].sort((a, b) => b.decisionsScored - a.decisionsScored).map((s) => ({ id: s.id, publisher: s.publisher, initial: s.initial, current: s.current, rewards: L.reviews.filter((r) => r.source_id === s.id).sort((a, b) => a.created_at.localeCompare(b.created_at)).map((r) => r.reward) }))} />
      </section>

      {/* Shadow */}
      <section className="block" aria-labelledby="shadow">
        <h2 id="shadow">Experimental analysis · No effect on trading</h2>
        <div className="grid cols-2" style={{ marginTop: 8 }}>
          <div className="panel"><h3>What happened to opportunities we skipped?</h3><p className="small">Unavailable. Measuring later price moves needs historical prices for each skipped ticker, and no approved historical-data source is connected. The method is to start from the first price after the decision and use the memo&apos;s horizon; it is documented in docs/learning-adaptation.md. Technical failures would be excluded.</p></div>
          <div className="panel"><h3>Where does each source perform best?</h3><p className="small">Sector classification unavailable. No verified sector data is stored, and sectors are not guessed from names.</p></div>
          <div className="panel"><h3>Magnitude-aware rewards (shadow)</h3><p className="small">Not configured. The candidate reward 0.5 + 0.5·tanh(return ÷ scale) needs an approved scale, and none of the existing risk parameters defines one. {L.reviews.length ? "" : "There are also no closed outcomes to compare yet."}</p></div>
          <div className="panel"><h3>Adaptive vs original weights</h3>
            <div className="kv-row"><span>Scored decisions compared</span><span>{evaluated.length} (excluded: {L.impacts.unscored_technical} technical, {L.impacts.insufficient_evidence} undeterminable)</span></div>
            <div className="kv-row"><span>Research-eligible · original weights</span><span>{origEligible}</span></div>
            <div className="kv-row"><span>Research-eligible · adaptive weights</span><span>{adaptEligible}</span></div>
            <div className="kv-row"><span>Newly eligible / ineligible</span><span>{L.impacts.became_eligible} / {L.impacts.became_ineligible}</span></div>
            <p className="small muted">Eligibility only; no portfolio P&amp;L is inferred.</p>
          </div>
        </div>
      </section>
    </Shell>
  );
}

function StepChart({ name, points }: { name: string; points: { versionId: number; weight: number; at: string; n: number; cycleId: number | null; initial: boolean }[] }) {
  if (!points.length) return <p className="small muted">{name}: no versions recorded.</p>;
  const W = 640, H = 120, L = 56, R = 12, T = 10, B = 24;
  const ys = points.map((p) => p.weight);
  const lo = Math.min(0.25, ...ys), hi = Math.max(0.98, ...ys);
  const y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const x = (i: number) => (points.length === 1 ? L + 8 : L + (i / (points.length - 1)) * (W - L - R));
  const path = points.map((p, i) => (i === 0 ? `M${x(i)},${y(p.weight)}` : `H${x(i)} V${y(p.weight)}`)).join(" ");
  return (
    <figure style={{ margin: "8px 0 14px" }}>
      <figcaption className="small"><strong>{name}</strong> · {points.length === 1 ? "initial weight only; no learning outcome yet" : `${points.length - 1} recorded update(s)`}</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`${name} weight history: ${points.map((p) => `${(p.weight * 100).toFixed(2)}%${p.initial ? " initial" : ""}`).join(", ")}`} style={{ maxWidth: W }}>
        {[0.25, 0.65, 0.98].map((v) => <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="currentColor" strokeOpacity={0.2} /><text x={L - 6} y={y(v) + 4} fontSize="12" textAnchor="end" fill="currentColor">{v.toFixed(2)}</text></g>)}
        <path d={path} fill="none" stroke="currentColor" strokeWidth={2} />
        {points.map((p, i) => <circle key={p.versionId} cx={x(i)} cy={y(p.weight)} r={4} fill={p.initial ? "var(--paper)" : "currentColor"} stroke="currentColor" strokeWidth={2}><title>{`${p.initial ? "Initial weight" : `After cycle ${p.cycleId}`}: ${(p.weight * 100).toFixed(2)}% · n=${p.n}`}</title></circle>)}
      </svg>
      <details><summary className="small">Values</summary><table className="records"><thead><tr><th>Version</th><th>Recorded</th><th className="n">Weight</th><th className="n">Outcomes</th><th>Cause</th></tr></thead>
        <tbody>{points.map((p) => <tr key={p.versionId}><td data-label="Version">{p.versionId}</td><td data-label="Recorded">{both(p.at)}</td><td data-label="Weight" className="n">{(p.weight * 100).toFixed(2)}%</td><td data-label="Outcomes" className="n">{p.n}</td><td data-label="Cause">{p.initial ? "Initial weight" : <Link href={`/review/trades/${p.cycleId}?view=now`}>Cycle {p.cycleId}</Link>}</td></tr>)}</tbody></table></details>
    </figure>
  );
}

type Stage = { label: string; state: "Completed" | "In progress" | "Waiting" | "Skipped" | "Blocked" | "Unavailable"; at: string | null; detail: string; href?: string };

async function loopFor(env: string, cycleId: number): Promise<Stage[] | null> {
  const r = (await q(`select cy.id, cy.symbol, cy.state, cy.closed_at, cy.realized_pnl::float pnl, cy.exit_cause, d.id did, d.created_at d_at, d.score::float score, d.source_weight::float w, d.reason, d.memo,
      st.url, st.publisher, st.published_at, st.discovered_at, e.id eid,
      (select created_at from risk_checks rc where rc.decision_id=d.id and rc.refusal is null order by id limit 1) rc_at,
      (select min(submitted_at) from broker_orders b join intents i on i.id=b.intent_id where i.cycle_id=cy.id) sub_at,
      (select json_build_object('n', count(*), 'qty', sum(qty), 'first', min(transacted_at)) from fills f where f.cycle_id=cy.id and f.side='buy') buys,
      (select row_to_json(x) from (select prior_weight::float, new_weight::float, reward::float, created_at from source_reviews where cycle_id=cy.id) x) review,
      (select count(*)::int from decisions d2 where d2.env=$2 and d2.created_at > (select created_at from source_reviews where cycle_id=cy.id)) later
    from cycles cy join decisions d on d.id=cy.decision_id join events e on e.id=d.event_id join stories st on st.id=e.primary_story_id where cy.id=$1 and cy.env=$2`, [cycleId, env]))[0];
  if (!r) return null;
  const m = (r.memo ?? {}) as Record<string, unknown>;
  const closed = r.state === "closed";
  const review = r.review as { prior_weight: number; new_weight: number; reward: number; created_at: string } | null;
  const ts = (x: unknown) => (x ? new Date(String(x)).toISOString() : null);
  return [
    { label: "News collected", state: "Completed", at: ts(r.published_at), detail: `${r.publisher} · event ${r.eid} · ${r.symbol}`, href: r.url },
    { label: "Evidence analysed", state: "Completed", at: ts(r.d_at), detail: `Materiality ${m.materiality}/2, directness ${m.directness}/2, timing ${m.timing}/2. ${r.reason}`, href: `/review/decisions/${r.did}` },
    { label: "Source-weighted score", state: "Completed", at: ts(r.d_at), detail: `Weight at decision ${pct(r.w)} → score ${Number(r.score).toFixed(4)} (threshold ${THRESHOLD}).` },
    { label: "Risk approval", state: r.rc_at ? "Completed" : "Unavailable", at: ts(r.rc_at), detail: r.rc_at ? "Approved under the deterministic risk contract." : "No approved risk check recorded.", href: `/review/trades/${r.id}?view=then` },
    { label: "Order and fill", state: (r.buys as { n: number })?.n ? "Completed" : r.sub_at ? "In progress" : "Waiting", at: ts((r.buys as { first: string })?.first ?? r.sub_at), detail: (r.buys as { n: number })?.n ? `${(r.buys as { qty: number }).qty} shares over ${(r.buys as { n: number }).n} fill(s).` : "No fill recorded.", href: `/review/trades/${r.id}?view=now` },
    { label: "Position closed", state: closed ? "Completed" : "Waiting", at: ts(r.closed_at), detail: closed ? `Realized ${signedUsd(r.pnl)} · exit ${r.exit_cause ?? "—"}.` : "Open; learning waits until it is flat and reconciled." },
    { label: "Outcome reviewed", state: review ? "Completed" : closed ? "In progress" : "Waiting", at: review?.created_at ?? null, detail: review ? `Reward ${review.reward}.` : "Happens once, when the cycle closes." },
    { label: "Source weight updated", state: review ? "Completed" : "Waiting", at: review?.created_at ?? null, detail: review ? `${pct(review.prior_weight)} → ${pct(review.new_weight)}.` : "Not yet." },
    { label: "Future decisions", state: review ? (r.later ? "Completed" : "Waiting") : "Waiting", at: null, detail: review ? `${r.later} decision(s) recorded after this update use the new weight.` : "Will use the updated weight once it exists." },
  ];
}
