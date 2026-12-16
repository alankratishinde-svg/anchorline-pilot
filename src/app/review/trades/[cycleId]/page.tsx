import Link from "next/link";
import { notFound } from "next/navigation";
import { requireRole } from "@/lib/auth";
import { q, one } from "@/lib/db";
import { appEnv } from "@/lib/config";
import { Shell } from "@/components/Shell";
import { DecisionLearning } from "@/components/DecisionLearning";
import { PrintButton } from "@/components/PrintButton";
import { buildTradeView } from "@/lib/views/trade";
import { usd, signedUsd, shares, both } from "@/lib/format";

export default async function TradeReview({ params, searchParams }: PageProps<"/review/trades/[cycleId]">) {
  const user = await requireRole(["reviewer"], "/review/trades");
  const { cycleId } = await params;
  const sp = await searchParams;
  const view = sp.view === "now" ? "now" : "then";
  if (!/^\d+$/.test(cycleId)) notFound();
  const env = appEnv();

  const cycle = await one(`select * from cycles where id=$1 and env=$2`, [cycleId, env]);
  if (!cycle) notFound();
  const decision = (await one(`select * from decisions where id=$1 and env=$2`, [cycle.decision_id, env]))!;
  const ev = (await one(`select * from events where id=$1 and env=$2`, [decision.event_id, env]))!;
  const [story, cnt, risk] = await Promise.all([
    one(`select * from stories where id=$1 and env=$2`, [ev.primary_story_id, env]),
    one(`select count(*)::int n from event_stories where event_id=$1`, [ev.id]),
    one(`select * from risk_checks where decision_id=$1 and refusal is null order by id limit 1`, [decision.id]),
  ]);
  const policyThen = risk?.policy_id ? await one(`select version from policies where id=$1 and env=$2`, [risk.policy_id, env]) : null;
  // Later facts are loaded only for the reconciled view, so the THEN render never holds them.
  const later = view === "now" ? await Promise.all([
    one(`select version from policies where env=$1 and status='active' order by version desc limit 1`, [env]),
    q(`select version, diff, applied_at from policies where env=$1 and version > $2 order by version`, [env, policyThen?.version ?? 1]),
    q(`select b.id, b.side, b.qty, b.status, b.submitted_at from broker_orders b join intents i on i.id=b.intent_id where i.cycle_id=$1 and b.env=$2 order by b.submitted_at`, [cycle.id, env]),
    q(`select id, side, qty, price, transacted_at from fills where cycle_id=$1 and env=$2 order by transacted_at`, [cycle.id, env]),
    one(`select * from source_reviews where cycle_id=$1`, [cycle.id]),
    q(`select distinct r.id, r.session_date, r.type, r.status, r.created_at from reports r join report_items ri on ri.report_id=r.id where ri.cycle_id=$1 and r.env=$2 order by r.created_at`, [cycle.id, env]),
  ]) : null;

  const v = buildTradeView({
    cycle, decision, story: story!, storyCount: cnt!.n, risk, policyThen, policyNow: later?.[0] ?? null, laterPolicies: later?.[1] ?? [],
    intents: [], orders: later?.[2] ?? [], fills: later?.[3] ?? [], review: later?.[4] ?? null, sourceWeightAtEntry: Number(decision.source_weight), reports: later?.[5] ?? [],
  }, view);
  const a = v.risk?.a ?? {};
  const back = sp.back ? `?${decodeURIComponent(String(sp.back))}` : "";

  return (
    <Shell user={user} path="/review/ledger">
      <p className="small no-print"><Link href={`/review/ledger${back}`}>← Decisions</Link></p>
      <div className="col-main" style={{ alignItems: "end" }}>
        <div>
          <div className="eyebrow">Transaction review · {v.stateLabel}</div>
          <h1>{v.symbol} · cycle {v.cycleId}</h1>
          <p className="lede">{v.memo.whatChanged ?? v.source.title}</p>
          <p className="small">{view === "then" ? <>As known at approval, {both(v.asOf)}.</> : <>Reconciled with broker fills as of this page load, {both(new Date())}.</>}</p>
        </div>
        <div>
          <p><a className="btn" href={v.source.url} target="_blank" rel="noopener noreferrer">View original disclosure</a></p>
          <p className="small muted">{v.source.publisher}</p>
          <div className="seg no-print" role="group" aria-label="Evidence view">
            <Link href={`?view=then${sp.back ? `&back=${encodeURIComponent(String(sp.back))}` : ""}`} aria-current={view === "then"}>What was known then</Link>
            <Link href={`?view=now${sp.back ? `&back=${encodeURIComponent(String(sp.back))}` : ""}`} aria-current={view === "now"}>Reconciled now</Link>
          </div>
        </div>
      </div>

      <div className="col-main" style={{ marginTop: 24 }}>
        <section>
          <h2>Decision memo, frozen at decision time</h2>
          <div className="memo-q" style={{ marginTop: 12 }}><h3>What changed?</h3><p>{v.memo.whatChanged ?? <span className="notrec">Not recorded</span>}</p></div>
          <div className="memo-q"><h3>Why it mattered</h3><p>{v.memo.whyItMattered ?? <span className="notrec">Not recorded</span>}</p></div>
          <div className="memo-q"><h3>Why within three sessions?</h3><p>{v.memo.horizon ? <>Expected reaction within {v.memo.horizon} session{v.memo.horizon > 1 ? "s" : ""} (model horizon). </> : null}<span className="notrec">Short-term rationale was not recorded as its own field.</span></p></div>
          <div className="memo-q"><h3>What could go wrong?</h3><p>{v.memo.risk ?? <span className="notrec">Not recorded</span>}</p></div>
          {v.memo.evidence.map((e, i) => <p key={i} className="quote">“{e}” <span className="source">· {v.source.publisher}</span></p>)}
          <div className="scores" aria-label="Signal scores, 0 to 2 each">
            <span>Materiality <b>{v.memo.scores.materiality ?? "—"}/2</b></span><span>Directness <b>{v.memo.scores.directness ?? "—"}/2</b></span><span>Timing <b>{v.memo.scores.timing ?? "—"}/2</b></span>
          </div>
          <p className="small muted" style={{ marginTop: 6 }}>Score {v.memo.score.toFixed(2)} = sum ÷ 6 × source weight {v.memo.weight.toFixed(2)}; entry bar 0.65. A signal score, not a probability of profit. Model {v.memo.model} · prompt {v.memo.prompt}.</p>
        </section>

        <aside>
          <div className="panel">
            <h2 className="h3">Risk approval{v.risk ? ` · policy v${v.risk.policyVersion}` : ""}</h2>
            {v.risk ? <>
              <div className="kv-row"><span>Approved</span><span>{v.risk.approvedQty} sh × {usd(v.risk.limit)} limit = {usd(v.risk.approvedUsd)}</span></div>
              <div className="kv-row"><span>Binding rule</span><span>{a.binding ?? "Not recorded"}</span></div>
              <div className="kv-row"><span>Target (5% of equity)</span><span>{usd(a.target)}</span></div>
              <div className="kv-row"><span>Cap room</span><span>{usd(a.capDollars)} − held {usd(a.held)} − pending {usd(a.pendingSameSymbol)} = {usd(a.nominalRoom)}</span></div>
              <div className="kv-row"><span>Execution buffer</span><span>−{usd(a.buffer)} → {usd(a.bufferedRoom)}</span></div>
              {v.risk.cash && <>
                <div className="kv-row"><span>Cash</span><span>{usd(v.risk.cash.cash)}</span></div>
                <div className="kv-row"><span>Commitments</span><span>−{usd(v.risk.cash.commitments)}</span></div>
                <div className="kv-row"><span>Reserve</span><span>−{usd(v.risk.cash.reserve)}</span></div>
                <div className="kv-row"><span>{v.risk.cash.allowanceLabel}</span><span>{v.risk.cash.allowance ? `−${usd(v.risk.cash.allowance)}` : "—"}</span></div>
                <div className="kv-row"><span><strong>Spendable (recorded)</strong></span><span><strong>{usd(v.risk.cash.spendable)}</strong></span></div>
                {v.risk.cash.difference && <p className="small"><strong>Unexplained difference:</strong> {usd(v.risk.cash.difference)}.</p>}
              </>}
              <div className="kv-row"><span>Post-trade weight</span><span>{a.postExposurePct ?? "—"}% of {a.cap ? Number(a.cap) * 100 : "—"}% limit</span></div>
            </> : <p className="muted">No approved risk check recorded.</p>}
          </div>

          {v.execution && (
            <div className="panel" aria-labelledby="exe">
              <h2 className="h3" id="exe">Approved / filled / remaining</h2>
              <div className="kv-row"><span>Approved</span><span>{v.risk?.approvedQty ?? "—"} sh</span></div>
              <div className="kv-row"><span>Filled</span><span>{shares(v.execution.summary.filled)} sh{v.execution.summary.avg ? ` @ ${usd(v.execution.summary.avg)} avg` : ""}</span></div>
              <div className="kv-row"><span>Pending at broker</span><span>{shares(v.execution.summary.pending)} sh</span></div>
              <div className="kv-row"><span>Not filled ({v.execution.summary.unfilledStatus ?? "none"})</span><span>{shares(v.execution.summary.unfilledClosed)} sh</span></div>
              <div className="kv-row"><span>Held now</span><span>{shares(v.execution.held)} sh</span></div>
              {v.execution.summary.limitNotionalOnFilled && <>
                <div className="kv-row"><span>Executed notional</span><span>{usd(v.execution.summary.executedNotional)}</span></div>
                <div className="kv-row"><span>At limit, same quantity</span><span>{usd(v.execution.summary.limitNotionalOnFilled)}</span></div>
                <p className="small">Filled {usd(v.execution.summary.belowLimit)} below the approved limit on the filled quantity. That is a price variance, not a profit.</p>
              </>}
              {v.execution.realized && <div className="kv-row"><span><strong>Realized result</strong></span><span><strong>{signedUsd(v.execution.realized)}</strong></span></div>}
            </div>
          )}
        </aside>
      </div>

      <section className="block">
        <h2>Evidence timeline</h2>
        <ol className="trail" style={{ marginTop: 12 }}>
          {v.steps.map((s) => (
            <li key={s.key} className={s.state === "done" ? "done" : "pending"}>
              <details open={s.key === "published" || s.key === "approved"}>
                <summary><span style={{ minWidth: 150 }}>{s.label}{s.state === "failed" ? " · failed" : s.state === "pending" ? " · pending" : ""}</span><span className="muted small num">{s.at ? both(s.at) : "not yet"}</span></summary>
                <div className="step-body">{s.detail}{s.link && <> · {s.link.href.startsWith("http") ? <a href={s.link.href} target="_blank" rel="noopener noreferrer">{s.link.text}</a> : <Link href={s.link.href}>{s.link.text}</Link>}</>}</div>
              </details>
            </li>
          ))}
        </ol>
        {view === "then" && <p className="small muted">This view holds only what existed at approval: no fills, reports, later policy or outcome. Switch to “Reconciled now” for those.</p>}
      </section>

      {v.execution && (
        <section className="block">
          <h2>Broker-confirmed fills</h2>
          <details open={v.execution.fills.length <= 6}>
            <summary>{v.execution.fills.length} fill{v.execution.fills.length === 1 ? "" : "s"}</summary>
            <table className="records">
              <thead><tr><th>Side</th><th className="n">Shares</th><th className="n">Price</th><th>Time</th><th>Execution reference</th></tr></thead>
              <tbody>{v.execution.fills.map((f) => <tr key={f.id}><td data-label="Side">{f.side}</td><td data-label="Shares" className="n">{shares(f.qty)}</td><td data-label="Price" className="n">{usd(f.price)}</td><td data-label="Time">{both(f.at)}</td><td data-label="Reference" className="mono">…{f.id.slice(-8)}</td></tr>)}</tbody>
            </table>
          </details>
          {v.policyChanges.length > 0 && <div className="banner" style={{ marginTop: 14 }}><strong>Policy changed after this decision.</strong>{v.policyChanges.map((p) => <p key={p.version} className="small">v{p.version}: {p.text} · applied {both(p.appliedAt)}</p>)}<p className="small">The approval above stands as made; later limits apply to later actions.</p></div>}
          <p style={{ marginTop: 12 }}>Source weight at entry {v.memo.weight.toFixed(2)}{v.execution.review ? <> → {v.execution.review.next.toFixed(2)} after this close (n = {v.execution.review.n}{v.execution.review.confounders ? `; ${v.execution.review.confounders}` : ""}).</> : <>; learning updates once this position closes.</>}</p>
          <p className="small">Reported to Karthik: {v.execution.reports.length ? v.execution.reports.map((r) => <Link key={r.id} href={`/review/reports/${r.id}`} style={{ marginRight: 12 }}>{r.label} ({r.status})</Link>) : "Awaiting the next report cutoff."}</p>
        </section>
      )}
      {v.execution && (
        <section className="block">
          <h2>Learning outcome</h2>
          {v.execution.review ? <p>{v.source.publisher}: weight {(v.execution.review.prior * 100).toFixed(2)}% → {(v.execution.review.next * 100).toFixed(2)}% after this close (n = {v.execution.review.n}){v.execution.review.confounders ? `; ${v.execution.review.confounders}` : ""}. <Link href="/review/learning">See its effect on later decisions</Link>.</p>
            : <p className="muted">Learning pending until this position closes.</p>}
        </section>
      )}
      <DecisionLearning env={env} decisionId={Number(decision.id)} />
      <p className="no-print small" style={{ marginTop: 24 }}><PrintButton /> <span className="muted">Prints this view only; references are shortened.</span></p>
    </Shell>
  );
}
