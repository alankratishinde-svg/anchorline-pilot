import Link from "next/link";
import Decimal from "decimal.js";
import { requireRole } from "@/lib/auth";
import { q, one } from "@/lib/db";
import { appEnv, ASSIGNMENT } from "@/lib/config";
import { Shell } from "@/components/Shell";
import { Chart } from "@/components/Chart";
import { systemSnapshot, sessionsReport } from "@/lib/views/data";
import { position, holdingDay, type Snap } from "@/lib/views/portfolio";
import { PILOT_SESSIONS } from "@/lib/views/status";
import { etDate } from "@/lib/calendar";
import { usd, signedUsd, both, et, shares, stopText } from "@/lib/format";

export default async function Overview() {
  const user = await requireRole(["reviewer"], "/review");
  const env = appEnv();
  const [sys, sessions, snap, series, commit, cycles, policy, latest, research, cost, closed] = await Promise.all([
    systemSnapshot(env), sessionsReport(env),
    one<Snap>(`select observed_at, equity::text, cash::text, long_value::text, positions from snapshots where env=$1 order by observed_at desc limit 1`, [env]),
    q(`select observed_at, equity from snapshots where env=$1 order by observed_at`, [env]),
    one(`select coalesce(sum((qty-filled_qty)*limit_price),0)::text t, count(*)::int n from broker_orders where env=$1 and side='buy' and status in ('new','accepted','partially_filled','pending_new')`, [env]),
    q(`select cy.*, (select sum(case when side='buy' then qty else -qty end) from fills f where f.cycle_id=cy.id)::text held,
         (select sum(qty*price)/nullif(sum(qty),0) from fills f where f.cycle_id=cy.id and side='buy')::text avg_buy
       from cycles cy where cy.env=$1 and cy.state in ('open','exiting','pending') order by cy.deadline_at nulls last`, [env]),
    one(`select version, rules, applied_at from policies where env=$1 and status='active' order by version desc limit 1`, [env]),
    one(`select cy.id, cy.symbol, cy.state, d.reason, d.memo, st.url, st.publisher, d.created_at from cycles cy join decisions d on d.id=cy.decision_id join events e on e.id=d.event_id join stories st on st.id=e.primary_story_id where cy.env=$1 and cy.state<>'void' order by cy.created_at desc limit 1`, [env]),
    q(`select coalesce(skip_code, action) k, count(*)::int n from decisions where env=$1 group by 1 order by 2 desc`, [env]),
    one(`select count(*)::int calls, count(*) filter (where not ok)::int failed from usage where env=$1 and session_date=$2`, [env, etDate(new Date())]),
    one(`select count(*)::int n, coalesce(sum(realized_pnl),0)::text pnl from cycles where env=$1 and state='closed'`, [env]),
  ]);
  const learnRow = await one(`select count(*)::int reviews, max(r.created_at) last from source_reviews r join cycles c on c.id=r.cycle_id where c.env=$1`, [env]).catch(() => null);
  // Entry/exit markers from confirmed fills only (first fill per order).
  const marks2 = await q(`select distinct on (order_id) order_id, symbol, side, transacted_at from fills where env=$1 order by order_id, transacted_at`, [env]);
  const p = snap ? position(snap, ASSIGNMENT.startingEquity, commit!.t) : null;
  const rules = { cap: 0.1, maxHoldSessions: 3, cashReserveUsd: 0, ...(policy?.rules ?? {}) };
  const marks = new Map((snap?.positions ?? []).map((x) => [x.symbol, x]));
  const nextExit = cycles.find((c) => c.deadline_at);
  const nextReport = sessions.find((s) => s.state === "Current" || s.state === "Upcoming");
  const today = etDate(new Date());
  const memo = (latest?.memo ?? {}) as Record<string, string>;
  const warn = sys.overall.health === "degraded" || sys.incidents.some((i) => !i.closed_at && i.severity === "critical" && !i.recoveredAt);
  const totalDecisions = research.reduce((a, r) => a + r.n, 0);

  return (
    <Shell user={user} path="/review">
      {warn && <div className="warnline" role="alert"><span><strong>{sys.overall.label}.</strong> {sys.entry}.</span><Link href="/review/system">View system status</Link></div>}
      <div className="col-main">
        <div>
          <h1 className="sr-only">Investment desk overview</h1>
          <div className="eyebrow">Portfolio equity · Alpaca paper account</div>
          {p ? <>
            <div className="lede-figure">{usd(p.equity)}</div>
            <p className="num"><span className={`flag ${Number(p.change) > 0 ? "" : Number(p.change) < 0 ? "down" : "flat"}`}>{signedUsd(p.change)} ({Number(p.changePct) > 0 ? "+" : ""}{p.changePct}%)</span> vs $100,000 start · <span className="source">broker snapshot {both(p.asOf)}</span></p>
          </> : <p className="lede">No confirmed broker snapshot yet.</p>}
          {latest && <p className="small" style={{ marginBottom: 6 }}>Latest position: <strong>{latest.symbol}</strong> · {latest.state} · <Link href={`/review/trades/${latest.id}`}>Review trade →</Link></p>}
          <Chart points={series.map((s) => ({ at: new Date(s.observed_at), value: Number(s.equity) }))} baseline={ASSIGNMENT.startingEquity} label="Portfolio equity" markers={marks2.map((m) => ({ at: new Date(m.transacted_at), label: m.symbol, kind: m.side === "buy" ? "buy" as const : "sell" as const }))} />
        </div>
        <aside>
          <div className="panel">
            <h2 className="h3">Cash and holdings</h2>
            {p ? <>
              <div className="allocbar" role="img" aria-label={`Invested ${p.investedPct}%, cash ${(100 - Number(p.investedPct)).toFixed(1)}%`}><span style={{ width: `${p.investedPct}%` }} /><span style={{ flex: 1 }} /></div>
              <div className="small muted">Solid: invested {p.investedPct}% · Hatched: cash</div>
              <div className="kv-row"><span>Broker cash</span><span>{usd(p.cash)}</span></div>
              <div className="kv-row"><span>Open buy orders (committed)</span><span>{Number(p.commitments) > 0 ? `−${usd(p.commitments)}` : usd(0)}</span></div>
              <div className="kv-row"><span><strong>Cash after commitments</strong></span><span><strong>{usd(p.cashAfterCommitments)}</strong></span></div>
              <div className="kv-row"><span>Holdings at market</span><span>{usd(p.invested)}</span></div>
              <div className="kv-row"><span>Total equity</span><span>{usd(p.equity)}</span></div>
              <p className="source" style={{ marginTop: 6 }}>{p.reconciles ? "Cash + holdings = equity in this snapshot." : `Cash + holdings differ from equity by ${usd(p.reconDiff)}; check the broker.`}</p>
            </> : <p className="muted">Not recorded yet.</p>}
          </div>
          <div className="panel">
            <h2 className="h3">Progress</h2>
            <div className="kv-row"><span>Completed trades</span><span>{closed!.n} / 20</span></div>
            <div className="kv-row"><span>Realized result</span><span>{signedUsd(closed!.pnl)}</span></div>
            <div className="kv-row"><span>Open positions</span><span>{cycles.filter((c) => c.state !== "pending").length}</span></div>
            <div className="kv-row"><span>Sessions left</span><span>{sessions.filter((s) => s.state === "Current" || s.state === "Upcoming").length} of 5</span></div>
          </div>
        </aside>
      </div>

      <div className="col-main" style={{ marginTop: 26 }}>
        <section className="panel">
          <h2>Latest investment decision</h2>
          {latest ? <>
            <p style={{ marginTop: 8 }}><strong>{latest.symbol}</strong> · {memo.change ?? latest.reason}</p>
            <p className="small">{latest.reason}</p>
            {memo.counterRisk && <p className="small"><strong>What could go wrong:</strong> {memo.counterRisk}</p>}
            <p><Link className="btn" href={`/review/trades/${latest.id}`}>Review trade</Link> <a className="small" style={{ marginLeft: 12 }} href={latest.url} target="_blank" rel="noopener noreferrer">Original source · {latest.publisher}</a></p>
          </> : <p className="muted">No position has been opened yet. Every decision, including skips, is in <Link href="/review/ledger?tab=skipped">Decisions</Link>.</p>}
        </section>
        <aside className="panel">
          <h2 className="h3">Next obligations</h2>
          <div className="kv-row"><span>Next exit</span><span>{nextExit ? <Link href={`/review/trades/${nextExit.id}`}>{nextExit.symbol} by {et(nextExit.deadline_at)}</Link> : "None"}</span></div>
          <div className="kv-row"><span>Active policy</span><span><Link href="/review/policy">v{policy?.version ?? 1}</Link> · {(rules.cap * 100).toFixed(0)}% cap · {rules.maxHoldSessions} sessions</span></div>
          <div className="kv-row"><span>Next report</span><span>{nextReport ? (nextReport.report ? `${nextReport.date}: ${nextReport.report.status}` : `${nextReport.date}: due 30 min before open`) : "Pilot ended"}</span></div>
          <div className="kv-row"><span>Entries</span><span>{sys.entry}</span></div>
          <div className="kv-row"><span>Learning</span><span><Link href="/review/learning">{learnRow ? `${learnRow.reviews} review(s) · latest ${learnRow.last ? et(learnRow.last) : "none yet"}` : "Not recorded"}</Link></span></div>
        </aside>
      </div>

      <section className="block">
        <h2>Open positions and outstanding orders</h2>
        {cycles.length === 0 ? <p className="muted">No open positions or working orders.</p> :
          <table className="records">
            <thead><tr><th>Ticker</th><th className="n">Shares</th><th className="n">Avg entry</th><th className="n">Latest mark</th><th className="n">Market value</th><th className="n">Unrealized</th><th className="n">Weight vs limit</th><th>Holding day</th><th>Sell by</th></tr></thead>
            <tbody>{cycles.map((c) => {
              const m = marks.get(c.symbol);
              const held = new Decimal(c.held ?? 0);
              const unreal = m && c.avg_buy ? new Decimal(m.price).sub(c.avg_buy).mul(held) : null;
              const weight = m && p ? new Decimal(m.value).div(p.equity).mul(100) : null;
              return (
                <tr key={c.id}>
                  <td data-label="Ticker"><Link href={`/review/trades/${c.id}`}>{c.symbol}</Link><div className="small muted">{c.state}</div></td>
                  <td data-label="Shares" className="n">{shares(held.toString())}</td>
                  <td data-label="Avg entry" className="n">{c.avg_buy ? usd(c.avg_buy) : "— Price pending"}</td>
                  <td data-label="Latest mark" className="n">{m ? usd(m.price) : "Not recorded"}{m && p && <div className="source">{et(p.asOf)}</div>}</td>
                  <td data-label="Market value" className="n">{m ? usd(m.value) : "—"}</td>
                  <td data-label="Unrealized" className="n">{unreal ? signedUsd(unreal.toFixed(2)) : "—"}</td>
                  <td data-label="Weight" className="n">{weight ? `${weight.toFixed(2)}% of ${(rules.cap * 100).toFixed(0)}%` : "—"}</td>
                  <td data-label="Holding day">{(() => { const h = holdingDay(c.first_fill_session ? String(c.first_fill_session).slice(0, 10) : null, today, PILOT_SESSIONS); return h ? `Day ${h} of ${rules.maxHoldSessions}` : "—"; })()}</td>
                  <td data-label="Sell by">{et(c.deadline_at)}</td>
                </tr>);
            })}</tbody>
          </table>}
        {Number(commit!.n) > 0 && <p className="small">{commit!.n} working buy order(s) at the broker. See <Link href="/review/ledger?tab=orders">open orders</Link>.</p>}
      </section>

      <div className="col-main" style={{ marginTop: 26 }}>
        <section className="panel">
          <h2>Research so far</h2>
          <p className="small muted">{totalDecisions} decisions recorded, one per unique news event. Failed model calls are unscored setup errors, not low-quality news.</p>
          <ul className="funnel">{research.slice(0, 7).map((r) => (
            <li key={r.k}><span>{r.k === "consider" ? "Passed research" : stopText(r.k)}</span><span className="num">{r.n}</span><span className="bar-wrap"><span className="bar" style={{ display: "block", width: `${(r.n / Math.max(1, totalDecisions)) * 100}%` }} /></span></li>))}</ul>
          <p style={{ marginTop: 10 }}><Link href="/review/intelligence">Open the news-to-trade view</Link></p>
        </section>
        <aside className="panel">
          <h2 className="h3">Sessions and cost</h2>
          {sessions.map((s) => <div key={s.date} className="kv-row"><span>{s.date}</span><span>{s.state}{s.report ? ` · report ${s.report.status}` : ""}</span></div>)}
          <div className="kv-row"><span>Model calls today</span><span>{cost!.calls} ({cost!.failed} failed)</span></div>
          <p className="small"><Link href="/review/cost">Daily cost</Link> · <Link href="/review/system">System status</Link></p>
        </aside>
      </div>
    </Shell>
  );
}
