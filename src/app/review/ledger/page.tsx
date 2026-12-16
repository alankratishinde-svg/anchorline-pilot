import Link from "next/link";
import { requireRole } from "@/lib/auth";
import { q } from "@/lib/db";
import { appEnv } from "@/lib/config";
import { Shell } from "@/components/Shell";
import { usd, signedUsd, shares, et, ist, stopText } from "@/lib/format";
import { RowLink } from "@/components/RowLink";

/** A research-approved candidate that never reached the broker: say why, honestly. */
/** Whole first sentence, never cut mid-thought. */
function firstSentence(t: string) {
  const m = t.match(/^.*?[.!?](\s|$)/);
  return (m ? m[0] : t).trim();
}

function eligibleText(createdAt: Date) {
  const ageH = (Date.now() - new Date(createdAt).getTime()) / 3.6e6;
  return ageH > 3 ? "Passed research; expired before an entry window (3 h limit)" : "Passed research; waiting for the entry window (open + 5 min)";
}

export default async function Ledger({ searchParams }: PageProps<"/review/ledger">) {
  const user = await requireRole(["reviewer"], "/review/ledger");
  const sp = await searchParams;
  const tab = sp.tab === "skipped" ? "skipped" : sp.tab === "orders" ? "orders" : "trades";
  const ticker = typeof sp.ticker === "string" ? sp.ticker.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 5) : "";
  const status = typeof sp.status === "string" ? sp.status.replace(/[^a-z_]/g, "") : "";
  const session = typeof sp.session === "string" && /^\d{4}-\d{2}-\d{2}$/.test(sp.session) ? sp.session : "";
  const env = appEnv();
  const back = encodeURIComponent(new URLSearchParams(Object.entries({ tab, ticker, status, session }).filter(([, v]) => v) as [string, string][]).toString());

  const trades = tab === "trades" ? await q(`
    select cy.*, d.reason, d.policy_id, p.version pv, st.url, st.publisher,
      (select coalesce(sum(qty),0) from fills f where f.cycle_id=cy.id and f.side='buy') bought,
      (select sum(qty*price)/nullif(sum(qty),0) from fills f where f.cycle_id=cy.id and f.side='buy') avg_buy
    from cycles cy join decisions d on d.id=cy.decision_id join events e on e.id=d.event_id join stories st on st.id=e.primary_story_id
    left join policies p on p.id=d.policy_id
    where cy.env=$1 and cy.state<>'void' and ($2='' or cy.symbol=$2) and ($3='' or cy.state=$3) and ($4='' or cy.first_fill_session::text=$4)
    order by cy.created_at desc limit 200`, [env, ticker, status, session]) : [];
  const skipped = tab === "skipped" ? await q(`
    select d.id, d.action, d.skip_code, d.reason, d.score, d.created_at, e.ticker, st.publisher, st.title, st.url,
      (select refusal from risk_checks rc where rc.decision_id=d.id and rc.refusal is not null order by id desc limit 1) refusal
    from decisions d join events e on e.id=d.event_id join stories st on st.id=e.primary_story_id
    where d.env=$1 and not exists (select 1 from cycles cy where cy.decision_id=d.id and cy.state<>'void')
      and ($2='' or e.ticker=$2) and ($3='' or lower(coalesce(d.skip_code,'risk'))=$3)
    order by d.created_at desc limit 300`, [env, ticker, status]) : [];
  const orders = tab === "orders" ? await q(`
    select b.*, i.cycle_id, i.leg from broker_orders b left join intents i on i.id=b.intent_id
    where b.env=$1 and b.status not in ('filled','canceled','expired','rejected','replaced') and ($2='' or b.symbol=$2) order by b.submitted_at desc`, [env, ticker]) : [];

  return (
    <Shell user={user} path="/review/ledger">
      <div className="eyebrow">Karthik · every decision, traded or not</div>
      <h1>Decisions</h1>
      <nav className="tabs" aria-label="Ledger">
        {(["trades", "skipped", "orders"] as const).map((t) => <Link key={t} href={`?tab=${t}`} aria-current={tab === t ? "page" : undefined}>{t === "trades" ? "Trades" : t === "skipped" ? "Skipped" : "Open orders"}</Link>)}
      </nav>
      <form className="filters" method="get">
        <input type="hidden" name="tab" value={tab} />
        <label>Ticker<input name="ticker" defaultValue={ticker} size={6} /></label>
        <label>Status<input name="status" defaultValue={status} size={12} placeholder={tab === "trades" ? "open, closed…" : "below_threshold…"} /></label>
        {tab === "trades" && <label>Session (ET)<input name="session" type="date" defaultValue={session} /></label>}
        <button className="btn ghost" type="submit">Filter</button>
      </form>

      {tab === "trades" && (trades.length === 0 ? <p className="muted">No position cycles yet. Every cycle here starts with a confirmed news-backed entry.</p> :
        <table className="records">
          <thead><tr><th>Ticker</th><th>Status</th><th className="n">Shares</th><th className="n">Avg fill</th><th>First fill</th><th>Sell by</th><th>Policy</th><th className="n">Result</th><th>Reason</th></tr></thead>
          <tbody>{trades.map((t) => (
            <RowLink key={t.id} href={`/review/trades/${t.id}?back=${back}`}>
              <td data-label="Ticker"><Link href={`/review/trades/${t.id}?back=${back}`}>{t.symbol}</Link></td>
              <td data-label="Status">{t.state}</td>
              <td data-label="Shares" className="n">{shares(t.bought)}</td>
              <td data-label="Avg fill" className="n">{t.avg_buy ? usd(t.avg_buy) : "— Price pending"}</td>
              <td data-label="First fill">{et(t.first_fill_at)}<div className="muted small">{ist(t.first_fill_at)}</div></td>
              <td data-label="Sell by">{et(t.deadline_at)}</td>
              <td data-label="Policy">v{t.pv ?? 1}</td>
              <td data-label="Result" className="n">{t.state === "closed" ? <><strong>{signedUsd(t.realized_pnl)}</strong><div className="small muted">closed {et(t.closed_at)}</div></> : t.state === "exiting" ? "Exit in progress" : t.state === "pending" ? "Order working" : <>Open<div className="small muted">result when flat</div></>}</td>
              <td data-label="Reason" className="small">{String(t.reason).slice(0, 140)} <a href={t.url} target="_blank" rel="noopener noreferrer">{t.publisher}</a></td>
            </RowLink>))}</tbody>
        </table>)}

      {tab === "skipped" && (skipped.length === 0 ? <p className="muted">No candidates evaluated yet.</p> :
        <table className="records">
          <thead><tr><th>Ticker</th><th>Why no trade</th><th className="n">Score</th><th>When</th><th>Story</th></tr></thead>
          <tbody>{skipped.map((s) => (
            <RowLink key={s.id} href={`/review/decisions/${s.id}`}>
              <td data-label="Ticker"><Link href={`/review/decisions/${s.id}`}>{s.ticker}</Link></td>
              <td data-label="Why no trade"><strong>{s.action === "skip" ? stopText(s.skip_code) : s.refusal ? stopText(s.refusal) : eligibleText(s.created_at)}</strong>{s.action === "skip" && !["MODEL_FAILURE", "INVALID_OUTPUT"].includes(s.skip_code) && <div className="small muted">{firstSentence(String(s.reason))}</div>}{["MODEL_FAILURE", "INVALID_OUTPUT"].includes(s.skip_code) && <details className="small"><summary>Technical detail</summary>{String(s.reason).slice(0, 200)}</details>}</td>
              <td data-label="Score" className="n">{["MODEL_FAILURE", "INVALID_OUTPUT"].includes(s.skip_code) || s.score === null ? <span className="muted">unscored</span> : Number(s.score).toFixed(2)}</td>
              <td data-label="When">{et(s.created_at)}</td>
              <td data-label="Story" className="small"><a href={s.url} target="_blank" rel="noopener noreferrer">{String(s.title).slice(0, 110)}</a> <span className="muted">· {s.publisher}</span></td>
            </RowLink>))}</tbody>
        </table>)}

      {tab === "orders" && (orders.length === 0 ? <p className="muted">No working orders at the broker as of the last reconciliation.</p> :
        <table className="records">
          <thead><tr><th>Ticker</th><th>Side</th><th className="n">Filled / qty</th><th className="n">Limit</th><th>Status</th><th>Submitted</th></tr></thead>
          <tbody>{orders.map((o) => (
            <tr key={o.id}>
              <td data-label="Ticker">{o.cycle_id ? <Link href={`/review/trades/${o.cycle_id}`}>{o.symbol}</Link> : `${o.symbol} (not ours)`}</td>
              <td data-label="Side">{o.side} · {o.leg ?? "unknown"}</td>
              <td data-label="Filled / qty" className="n">{shares(o.filled_qty)} / {shares(o.qty)}</td>
              <td data-label="Limit" className="n">{usd(o.limit_price, "market")}</td>
              <td data-label="Status">{o.status}</td>
              <td data-label="Submitted">{et(o.submitted_at)}</td>
            </tr>))}</tbody>
        </table>)}
    </Shell>
  );
}
