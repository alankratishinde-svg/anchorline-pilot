import Link from "next/link";
import { requireRole } from "@/lib/auth";
import { q, one } from "@/lib/db";
import { appEnv, ASSIGNMENT } from "@/lib/config";
import { Shell } from "@/components/Shell";
import { usd, signedUsd, both, ago, et } from "@/lib/format";

const PILOT_DAYS = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"];

export default async function Status() {
  const user = await requireRole(["reviewer"], "/review");
  const env = appEnv();
  const lastRun = await one(`select * from runs where env=$1 order by started_at desc limit 1`, [env]);
  const jobs = await q(`select * from job_state where env=$1`, [env]);
  const job = (n: string) => jobs.find((j) => j.name === n);
  const ctl = await one(`select entries_enabled, stop_reason from control where env=$1`, [env]);
  const incidents = await q(`select * from incidents where env=$1 and closed_at is null order by opened_at desc limit 20`, [env]);
  const snap = await one(`select * from snapshots where env=$1 order by observed_at desc limit 1`, [env]);
  const commits = await one(`select coalesce(sum((b.qty-b.filled_qty)*b.limit_price),0) t from broker_orders b where b.env=$1 and b.side='buy' and b.status in ('new','accepted','partially_filled','pending_new')`, [env]);
  const closed = await one(`select count(*)::int n, coalesce(sum(realized_pnl),0) pnl from cycles where env=$1 and state='closed'`, [env]);
  const exitsDue = await q(`select id, symbol, deadline_at from cycles where env=$1 and state in ('open','exiting') order by deadline_at`, [env]);
  const cost = await one(`select count(*)::int calls, sum(est_cost_usd) est from usage where env=$1 and session_date = (now() at time zone 'America/New_York')::date`, [env]);
  const runsBySession = await q(`select session_date::text d, count(*)::int n, min(started_at) first from runs where env=$1 and session_date is not null group by 1`, [env]);
  const reports = await q(`select session_date::text d, type, status, late from reports where env=$1`, [env]);
  const policy = await one(`select version from policies where env=$1 and status='active' order by version desc limit 1`, [env]);

  const hbAge = lastRun ? (Date.now() - new Date(lastRun.started_at).getTime()) / 60000 : Infinity;
  const ran = hbAge < 3;
  const fresh = (n: string, min: number) => {
    const j = job(n);
    if (!j?.last_success) return { ok: false, text: j?.last_error ? `failing: ${j.last_error}` : "never succeeded" };
    const age = (Date.now() - new Date(j.last_success).getTime()) / 60000;
    return { ok: age < min && !j.last_error, text: `${j.last_error ? `last error: ${j.last_error.slice(0, 80)} · ` : ""}ok ${ago(j.last_success)}` };
  };
  const feeds = [
    ["Scheduler", { ok: ran, text: lastRun ? `last tick ${ago(lastRun.started_at)} (${lastRun.status})` : "no tick yet" }],
    ["Broker reconciliation", fresh("reconcile", 3)],
    ["Policy mailbox", fresh("inbox", 3)],
    ["News feed", fresh("news", 15)],
    ["Research model", fresh("research", 30)],
    ["Reports", fresh("reports", 3)],
  ] as const;
  const equity = snap ? Number(snap.equity) : null;
  const cashAfter = snap ? Number(snap.cash) - Number(commits!.t) : null;

  return (
    <Shell user={user} path="/review">
      <div className="eyebrow">Karthik · investment desk</div>
      <h1>{ran ? "The system is running." : "The system has not run in the last 3 minutes."}</h1>
      <p className="lede">Last heartbeat {lastRun ? both(lastRun.started_at) : "never"}. New entries are <strong>{ctl?.stop_reason ? `stopped (${ctl.stop_reason})` : ctl?.entries_enabled ? "enabled" : "disabled"}</strong>; exits and reconciliation always run. Policy v{policy?.version ?? 1} active.</p>

      <section className="block">
        <h2>Did it run?</h2>
        <table className="health" style={{ marginTop: 8 }}>
          <thead><tr><th>Component</th><th>Status</th><th>Detail</th></tr></thead>
          <tbody>{feeds.map(([k, v]) => <tr key={k}><td data-label="Component">{k}</td><td data-label="Status"><span className={`status ${v.ok ? "ok" : "bad"}`}>{v.ok ? "Healthy" : "Attention"}</span></td><td data-label="Detail" className="small">{v.text}</td></tr>)}</tbody>
        </table>
        <h3 style={{ marginTop: 18 }}>Pilot sessions</h3>
        <table className="records">
          <thead><tr><th>Session (ET)</th><th>Runs</th><th>Pre-open report</th></tr></thead>
          <tbody>{PILOT_DAYS.map((d) => {
            const r = runsBySession.find((x) => x.d === d);
            const rep = reports.find((x) => x.d === d && x.type === "preopen");
            const past = new Date(`${d}T21:00:00Z`) < new Date();
            return <tr key={d}><td data-label="Session">{d}</td><td data-label="Runs">{r ? `${r.n} ticks from ${et(r.first)}` : past ? "Missed: the system went live on 15 Dec at 18:10 IST. Nothing was back-filled." : "Upcoming"}</td><td data-label="Report">{rep ? `${rep.status}${rep.late ? " (late)" : ""}` : past ? "Not sent" : "Due open − 30 min"}</td></tr>;
          })}</tbody>
        </table>
      </section>

      {incidents.length > 0 && (
        <section className="block" aria-labelledby="exc">
          <h2 id="exc">Open exceptions ({incidents.length})</h2>
          <ul>{incidents.map((i) => <li key={i.id}><strong>{i.kind}</strong> · {i.severity} · {i.detail} <span className="muted small">{both(i.opened_at)}</span></li>)}</ul>
        </section>
      )}

      <section className="block">
        <h2>Portfolio</h2>
        <div className="grid cols-4" style={{ marginTop: 10 }}>
          <div className="stat"><div className="k">Equity</div><div className="v">{equity === null ? "—" : usd(equity)}</div><div className="s">{equity === null ? "No confirmed snapshot" : `${signedUsd(equity - ASSIGNMENT.startingEquity)} vs $100,000 · ${et(snap!.observed_at)}`}</div></div>
          <div className="stat"><div className="k">Cash after commitments</div><div className="v">{cashAfter === null ? "—" : usd(cashAfter)}</div><div className="s">{cashAfter !== null && cashAfter > 0 ? "Positive" : cashAfter === null ? "Unknown" : "NOT POSITIVE"}</div></div>
          <div className="stat"><div className="k">Completed trades</div><div className="v">{closed!.n} / 20</div><div className="s">Realized {signedUsd(closed!.pnl)}</div></div>
          <div className="stat"><div className="k">Model calls today</div><div className="v">{cost!.calls}</div><div className="s">{cost!.est ? `est. ${usd(cost!.est)}` : "free tier; billed amount unverified"} · <Link href="/review/cost">cost</Link></div></div>
        </div>
        <h3 style={{ marginTop: 18 }}>Exits due</h3>
        {exitsDue.length === 0 ? <p className="muted">No open positions.</p> :
          <ul>{exitsDue.map((x) => <li key={x.id}><Link href={`/review/trades/${x.id}`}>{x.symbol}</Link> · sell by {both(x.deadline_at)}</li>)}</ul>}
      </section>
    </Shell>
  );
}
