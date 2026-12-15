import { requireRole } from "@/lib/auth";
import { appEnv, ASSIGNMENT } from "@/lib/config";
import { one } from "@/lib/db";
import { series, activityLine } from "@/lib/portfolio";
import { Shell } from "@/components/Shell";
import { Chart } from "@/components/Chart";
import { usd, signedUsd, pct, both } from "@/lib/format";

export default async function Owner() {
  const user = await requireRole(["owner", "reviewer"], "/owner");
  const env = appEnv();
  const s = await series(env);
  const last = s[s.length - 1];
  const closed = await one(`select count(*)::int n from cycles where env=$1 and state='closed'`, [env]);
  const start = ASSIGNMENT.startingEquity;
  const activity = await activityLine(env);
  return (
    <Shell user={user} path="/owner">
      <div className="eyebrow">Mr Anand · portfolio summary</div>
      <h1>What happened to our $100,000?</h1>
      <p className="lede" role="status">{activity}</p>
      {!last ? <p className="lede">Monitoring started · No confirmed broker value yet. The first value appears after the system's first successful broker check.</p> : <>
        <div className="grid cols-3" style={{ marginTop: 20 }}>
          <div className="stat"><div className="k">Value now</div><div className="v">{usd(last.equity)}</div><div className="s">As of {both(last.at)}</div></div>
          <div className="stat"><div className="k">Change since start</div><div className="v">{signedUsd(last.equity - start)}</div><div className="s">{pct(((last.equity - start) / start) * 100)} vs $100,000</div></div>
          <div className="stat"><div className="k">Cash available</div><div className="v">{usd(last.cash)}</div><div className="s">Invested in shares {usd(last.long)}</div></div>
        </div>
        <section className="block">
          <h2>Value over the pilot</h2>
          <Chart points={s.map((p) => ({ at: p.at, value: p.equity }))} baseline={start} label="Portfolio value in USD" />
          <p className="small muted">{closed!.n} completed trade{closed!.n === 1 ? "" : "s"} so far. Pretend money at real prices; no guaranteed return.</p>
        </section>
      </>}
    </Shell>
  );
}
