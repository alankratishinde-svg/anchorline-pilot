import { requireRole } from "@/lib/auth";
import { q, one } from "@/lib/db";
import { appEnv, settings } from "@/lib/config";
import { Shell } from "@/components/Shell";
import { usd, both } from "@/lib/format";

export default async function Cost() {
  const user = await requireRole(["reviewer"], "/review/cost");
  const env = appEnv();
  // One row per ET session day: totals first, detail by model below.
  const days = await q(`
    with u as (select session_date d, count(*)::int calls, count(*) filter (where ok)::int ok,
                 count(*) filter (where not ok)::int failed, coalesce(sum(tokens_in),0)::int tin, coalesce(sum(tokens_out),0)::int tout,
                 sum(est_cost_usd) est, count(est_cost_usd)::int priced
               from usage where env=$1 group by 1),
         c as (select (closed_at at time zone 'America/New_York')::date d, count(*)::int closed from cycles where env=$1 and state='closed' group by 1),
         r as (select session_date d, count(*)::int ticks from runs where env=$1 group by 1)
    select coalesce(u.d, r.d)::text d, coalesce(u.calls,0) calls, coalesce(u.ok,0) ok, coalesce(u.failed,0) failed, coalesce(u.tin,0) tin, coalesce(u.tout,0) tout,
           u.est, coalesce(u.priced,0) priced, coalesce(c.closed,0) closed, coalesce(r.ticks,0) ticks
    from u full join r on r.d=u.d left join c on c.d=coalesce(u.d, r.d) where coalesce(u.d, r.d) is not null order by 1 desc`, [env]);
  const models = await q(`select session_date::text d, model, count(*)::int calls, count(*) filter (where ok)::int ok, count(*) filter (where not ok)::int failed, round(avg(latency_ms))::int lat
    from usage where env=$1 group by 1,2 order by 1 desc, 2`, [env]);
  const cap = await one(`select count(*)::int used, min(at) oldest from usage where env=$1 and provider='gemini' and at > now() - interval '24 hours'`, [env]);
  const queued = await one(`select count(*)::int n from events where env=$1 and status='new'`, [env]);
  const limit = settings.geminiDailyCallCap();

  return (
    <Shell user={user} path="/review/cost">
      <div className="eyebrow">Karthik · cost of running the system</div>
      <h1>Daily operating cost</h1>
      <p className="lede">Every service runs on a free plan with no payment card attached, so the amount billed is $0. Provider usage pages have not been checked, so that $0 is recorded but not independently verified. The analyst baseline is 2 hours of work per session.</p>

      <table className="records" style={{ marginTop: 18 }}>
        <thead><tr><th>Session (ET)</th><th className="n">Billed</th><th className="n">Model calls</th><th className="n">Failed</th><th className="n">Tokens in / out</th><th className="n">Est. at list price</th><th className="n">Runs</th><th className="n">Cost per completed trade</th></tr></thead>
        <tbody>{days.length === 0 ? <tr><td colSpan={8} className="muted">No activity recorded yet.</td></tr> : days.map((r) => (
          <tr key={r.d}>
            <td data-label="Session"><strong>{r.d}</strong></td>
            <td data-label="Billed" className="n"><strong>$0.00</strong></td>
            <td data-label="Model calls" className="n">{r.calls}</td>
            <td data-label="Failed" className="n">{r.failed}{r.failed > 0 && <div className="small muted">setup errors, not billed</div>}</td>
            <td data-label="Tokens" className="n">{r.tin.toLocaleString("en-US")} / {r.tout.toLocaleString("en-US")}</td>
            <td data-label="Est. list price" className="n">{r.priced ? usd(r.est) : "not configured"}</td>
            <td data-label="Runs" className="n">{r.ticks}</td>
            <td data-label="Per trade" className="n">{r.closed === 0 ? "no completed trades" : r.priced ? usd(Number(r.est) / r.closed) : `$0.00 / ${r.closed}`}</td>
          </tr>))}</tbody>
      </table>

      <section className="block">
        <h2>Model calls by model</h2>
        <table className="records"><thead><tr><th>Session</th><th>Model</th><th className="n">Succeeded</th><th className="n">Success rate</th><th className="n">Avg time</th></tr></thead>
          <tbody>{models.map((m, i) => <tr key={i}><td data-label="Session">{m.d}</td><td data-label="Model">{m.model}{m.ok === 0 ? " (retired for new keys; replaced)" : ""}</td><td data-label="Succeeded" className="n">{m.ok} of {m.calls}</td><td data-label="Rate" className="n">{((m.ok / m.calls) * 100).toFixed(1)}%</td><td data-label="Avg time" className="n">{(m.lat / 1000).toFixed(1)} s</td></tr>)}</tbody></table>
        <p className="small muted">Historical setup failures (an invalid key and a retired model on 15 Dec) are shown per model, so they don't mix with the current model's success rate.</p>
      </section>

      <section className="block">
        <h2>Model allowance</h2>
        <div className="kv-row"><span>Application cap (rolling 24 hours)</span><span>{limit} calls</span></div>
        <div className="kv-row"><span>Used in the last 24 hours</span><span>{cap!.used}</span></div>
        <div className="kv-row"><span>Remaining</span><span>{Math.max(0, limit - cap!.used)}</span></div>
        <div className="kv-row"><span>Next call frees up</span><span>{cap!.oldest && cap!.used >= limit ? both(new Date(new Date(cap!.oldest).getTime() + 24 * 3600_000)) : "Not capped now"}</span></div>
        <div className="kv-row"><span>Events waiting for analysis</span><span>{queued!.n}</span></div>
        <div className="kv-row"><span>Provider (Google) free-tier quota</span><span>Not recorded by this system</span></div>
      </section>

      <section className="block">
        <h2>Services behind each day</h2>
        <table className="records"><thead><tr><th>Service</th><th>Plan</th><th className="n">Billed per day</th><th>What it does</th></tr></thead><tbody>
          <tr><td data-label="Service">Vercel</td><td data-label="Plan">Hobby (free)</td><td data-label="Billed" className="n">$0.00</td><td data-label="Does">Website and the minute-by-minute runs</td></tr>
          <tr><td data-label="Service">Neon Postgres</td><td data-label="Plan">Free</td><td data-label="Billed" className="n">$0.00</td><td data-label="Does">Stores every decision and fill</td></tr>
          <tr><td data-label="Service">cron-job.org</td><td data-label="Plan">Free</td><td data-label="Billed" className="n">$0.00</td><td data-label="Does">Starts a run every minute</td></tr>
          <tr><td data-label="Service">Google Gemini</td><td data-label="Plan">Free tier</td><td data-label="Billed" className="n">$0.00</td><td data-label="Does">Reads news; capped at 200 calls a day</td></tr>
          <tr><td data-label="Service">Gmail</td><td data-label="Plan">School account</td><td data-label="Billed" className="n">$0.00</td><td data-label="Does">Reads instructions, sends reports</td></tr>
          <tr><td data-label="Service">Alpaca</td><td data-label="Plan">Paper (free)</td><td data-label="Billed" className="n">$0.00</td><td data-label="Does">Orders, fills, prices, news</td></tr>
        </tbody></table>
      </section>
    </Shell>
  );
}
