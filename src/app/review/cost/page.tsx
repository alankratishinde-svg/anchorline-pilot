import { requireRole } from "@/lib/auth";
import { q, one } from "@/lib/db";
import { appEnv } from "@/lib/config";
import { Shell } from "@/components/Shell";
import { usd } from "@/lib/format";

export default async function Cost() {
  const user = await requireRole(["reviewer"], "/review/cost");
  const env = appEnv();
  const days = await q(`select session_date::text d, provider, model, count(*)::int calls, sum(tokens_in)::int tin, sum(tokens_out)::int tout, sum(retries)::int retries,
    round(avg(latency_ms))::int lat, sum(est_cost_usd) est, bool_and(free_tier) free, count(*) filter (where not ok)::int failed
    from usage where env=$1 group by 1,2,3 order by 1 desc`, [env]);
  const closed = await one(`select count(*)::int n from cycles where env=$1 and state='closed'`, [env]);
  return (
    <Shell user={user} path="/review/cost">
      <h1>Daily operating cost</h1>
      <p className="lede">Verified billed amount: <strong>$0.00 on every service is not verified</strong> until each provider's billing page is checked; all services run on free plans with no card on file. Estimated equivalents appear only where a documented unit rate is configured.</p>
      <table className="records" style={{ marginTop: 14 }}>
        <thead><tr><th>Session (ET)</th><th>Provider / model</th><th className="n">Calls</th><th className="n">Tokens in / out</th><th className="n">Retries</th><th className="n">Failed</th><th className="n">Avg latency</th><th className="n">Est. equivalent</th></tr></thead>
        <tbody>{days.length === 0 ? <tr><td colSpan={8} className="muted">No model calls recorded yet.</td></tr> : days.map((r, i) => (
          <tr key={i}><td data-label="Session">{r.d}</td><td data-label="Provider">{r.provider} · {r.model}{r.free ? " (free tier)" : ""}</td><td data-label="Calls" className="n">{r.calls}</td><td data-label="Tokens" className="n">{r.tin ?? "—"} / {r.tout ?? "—"}</td><td data-label="Retries" className="n">{r.retries}</td><td data-label="Failed" className="n">{r.failed}</td><td data-label="Latency" className="n">{r.lat} ms</td><td data-label="Est." className="n">{r.est === null ? "unknown" : usd(r.est)}</td></tr>))}</tbody>
      </table>
      <section className="block">
        <h2>Fixed services (per day)</h2>
        <table className="records"><thead><tr><th>Service</th><th>Plan</th><th>Billed</th><th>Basis</th></tr></thead><tbody>
          <tr><td data-label="Service">Vercel hosting + functions</td><td data-label="Plan">Hobby</td><td data-label="Billed">$0 plan price; usage unverified</td><td data-label="Basis">~1,440 cron invocations/day during the pilot</td></tr>
          <tr><td data-label="Service">Neon Postgres</td><td data-label="Plan">Free</td><td data-label="Billed">$0 plan price; usage unverified</td><td data-label="Basis">compute hours while ticks run</td></tr>
          <tr><td data-label="Service">cron-job.org scheduler</td><td data-label="Plan">Free</td><td data-label="Billed">$0</td><td data-label="Basis">1 job, every minute</td></tr>
          <tr><td data-label="Service">Gmail (IMAP/SMTP)</td><td data-label="Plan">School account</td><td data-label="Billed">$0</td><td data-label="Basis">1 report/session + inbox polls</td></tr>
          <tr><td data-label="Service">Alpaca paper + IEX data</td><td data-label="Plan">Free</td><td data-label="Billed">$0</td><td data-label="Basis">paper account, free data feed</td></tr>
        </tbody></table>
        <p style={{ marginTop: 12 }}>Cost per completed trade: {closed!.n === 0 ? "unavailable (no completed trades yet)" : "see estimated equivalent ÷ " + closed!.n}. Baseline: analyst 2 hours per session.</p>
      </section>
    </Shell>
  );
}
