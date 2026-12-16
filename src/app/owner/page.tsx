import { requireRole } from "@/lib/auth";
import { appEnv, ASSIGNMENT } from "@/lib/config";
import { one } from "@/lib/db";
import { series } from "@/lib/portfolio";
import { Shell } from "@/components/Shell";
import { Chart } from "@/components/Chart";
import { usd, signedUsd, both } from "@/lib/format";

export default async function Owner() {
  const user = await requireRole(["owner", "reviewer"], "/owner");
  const env = appEnv();
  const s = await series(env);
  const last = s[s.length - 1];
  const counts = await one(`select count(*) filter (where state='closed')::int closed, count(*) filter (where state in ('open','exiting'))::int open,
    coalesce(sum(realized_pnl) filter (where state='closed'),0)::float realized from cycles where env=$1`, [env]);
  const start = ASSIGNMENT.startingEquity;
  const change = last ? last.equity - start : 0;
  const investedPct = last && last.equity > 0 ? (last.long / last.equity) * 100 : 0;
  // Two plain sentences generated from current records only.
  const summary = last ? [
    `The portfolio is worth ${usd(last.equity)}, ${change === 0 ? "unchanged" : `${change > 0 ? "up" : "down"} ${usd(Math.abs(change))}`} from the $100,000 start.`,
    counts!.open + counts!.closed === 0 ? "No trade has been made yet; the system only buys on qualifying company news." :
      `${counts!.open} position${counts!.open === 1 ? " is" : "s are"} open and ${counts!.closed} trade${counts!.closed === 1 ? " has" : "s have"} completed${counts!.closed ? `, realizing ${signedUsd(counts!.realized)}` : ""}; ${investedPct.toFixed(1)}% of the money is invested.`,
  ] : [];

  return (
    <Shell user={user} path="/owner">
      <div className="eyebrow">Mr Anand · portfolio summary</div>
      <h1>What happened to our $100,000?</h1>
      {!last ? <p className="lede">Monitoring started · no confirmed value yet.</p> : <>
        <div className="col-main" style={{ marginTop: 14 }}>
          <div>
            <div className="lede-figure">{usd(last.equity)}</div>
            <p className="num" style={{ fontSize: 17 }}><span className={`flag ${change > 0 ? "" : change < 0 ? "down" : "flat"}`}>{signedUsd(change)} ({change > 0 ? "+" : change < 0 ? "−" : "±"}{Math.abs((change / start) * 100).toFixed(2)}%)</span> since 14 Dec</p>
            <p className="source">Broker value as of {both(last.at)}</p>
            <p style={{ marginTop: 12, maxWidth: "60ch" }}>{summary.join(" ")}</p>
          </div>
          <aside className="panel">
            <h2 className="h3">Where the money is</h2>
            <div className="allocbar" role="img" aria-label={`Invested ${investedPct.toFixed(1)}%, cash ${(100 - investedPct).toFixed(1)}%`}><span style={{ width: `${investedPct}%` }} /><span style={{ flex: 1 }} /></div>
            <div className="kv-row"><span>Invested in shares</span><span>{usd(last.long)}</span></div>
            <div className="kv-row"><span>Cash</span><span>{usd(last.cash)}</span></div>
            <div className="kv-row"><span>Open positions</span><span>{counts!.open}</span></div>
            <div className="kv-row"><span>Completed trades</span><span>{counts!.closed}</span></div>
          </aside>
        </div>
        <section className="block">
          <h2>Value over the pilot</h2>
          <Chart points={s.map((p) => ({ at: p.at, value: p.equity }))} baseline={start} label="Portfolio value" />
          <p className="small muted">Pretend money at real prices; no guaranteed return.</p>
        </section>
      </>}
    </Shell>
  );
}
