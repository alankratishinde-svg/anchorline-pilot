import Link from "next/link";
import { requireRole } from "@/lib/auth";
import { appEnv } from "@/lib/config";
import { Shell } from "@/components/Shell";
import { loadLearning } from "@/lib/views/learning";
import { systemSnapshot, sessionsReport } from "@/lib/views/data";
import { both, ago, et } from "@/lib/format";

const WORD = { operational: "Operational", standby: "Scheduled standby", degraded: "Degraded", unknown: "Not recorded" } as const;

export default async function System() {
  const user = await requireRole(["reviewer"], "/review/system");
  const env = appEnv();
  const [s, sessions, learn] = await Promise.all([systemSnapshot(env), sessionsReport(env), loadLearning(env, "all").catch(() => null)]);
  const learnChecks = learn?.checks ?? null;
  const active = s.incidents.filter((i) => !i.closed_at);
  const closed = s.incidents.filter((i) => i.closed_at);
  return (
    <Shell user={user} path="/review/system">
      <div className="eyebrow">Karthik · is the system running?</div>
      <h1>{s.overall.label}</h1>
      <p className="lede">{s.heartbeat.text}{s.lastTick ? ` · last run ${both(s.lastTick)}` : ""}. {s.phase.label}. {s.entry}. A heartbeat proves the scheduler ran, not that every check passed; each service is judged below.</p>

      <section className="block">
        <h2>Services</h2>
        <table className="health" style={{ marginTop: 8 }}>
          <thead><tr><th>Service</th><th>State</th><th>Last success</th><th>Last attempt</th><th>Impact</th></tr></thead>
          <tbody>{s.services.map((v) => (
            <tr key={v.key}>
              <td data-label="Service">{v.label}</td>
              <td data-label="State"><span className={`status ${v.health === "operational" ? "ok" : v.health === "degraded" ? "bad" : ""}`}>{WORD[v.health]}</span><div className="small muted">{v.text.replace(/from (\S+Z)/, (_, d) => `from ${et(d)}`)}</div></td>
              <td data-label="Last success" className="small">{v.lastSuccess ? ago(v.lastSuccess) : "never"}</td>
              <td data-label="Last attempt" className="small">{v.lastAttempt ? ago(v.lastAttempt) : "never"}</td>
              <td data-label="Impact" className="small">{v.impact ?? "None"}{v.diagnostic && <details><summary className="small">Diagnostic</summary><span className="mono">{v.diagnostic.slice(0, 160)}</span></details>}</td>
            </tr>))}</tbody>
        </table>
      </section>

      <section className="block">
        <h2>Research and news coverage</h2>
        <div className="kv-row"><span>Last valid analysis</span><span>{s.research?.lastValidAt ? both(s.research.lastValidAt) : "Not recorded since the attempt ledger began"}</span></div>
        <div className="kv-row"><span>Last research pass</span><span>{s.research?.lastOutcome ? `${s.research.lastOutcome.replace(/_/g, " ")} · ${both(s.research.lastOutcomeAt)}` : "Not recorded"}</span></div>
        <div className="kv-row"><span>Model requests, rolling 24 hours</span><span>{s.budget ? `${s.budget.used} of ${s.budget.cap}${s.budget.used > s.budget.cap ? ` (over by ${s.budget.used - s.budget.cap})` : ""}${s.budget.legacyEstimated ? " · includes estimated legacy rows" : ""}` : "Not available (attempt ledger not migrated)"}</span></div>
        <div className="kv-row"><span>Next request possible</span><span>{s.budget ? (s.budget.admission.ok ? "Now" : s.budget.admission.nextAt ? both(s.budget.admission.nextAt) : "Unknown") : "Unknown"}</span></div>
        <div className="kv-row"><span>Provider (Google) allowance</span><span>Not known to this system</span></div>
        <div className="kv-row"><span>News ranges awaiting recovery</span><span>{s.news?.gaps?.length ?? 0} open · {s.news?.recoveredGaps ?? 0} recovered · {s.news?.expiredGaps ?? 0} expired</span></div>
        {s.news?.gaps?.length ? <ul className="small">{s.news.gaps.map((g, i) => <li key={i}>{both(g.from)} → {both(g.to)}</li>)}</ul> : null}
      </section>

      <p className="small">Learning consistency: <strong>{learnChecks === null ? "Unavailable" : learnChecks.every((c) => c.ok !== false) ? "Consistent" : "Inconsistent"}</strong>{learnChecks?.filter((c) => c.ok === false).map((c) => ` · ${c.detail}`)} · <Link href="/review/learning#health">details</Link></p>

      <section className="block">
        <h2>Pilot sessions</h2>
        <table className="records"><thead><tr><th>Session (ET)</th><th>State</th><th className="n">Runs</th><th>Pre-open report</th></tr></thead>
          <tbody>{sessions.map((x) => (
            <tr key={x.date}><td data-label="Session">{x.date}</td><td data-label="State">{x.state === "Missed" ? "Missed: the system went live on 15 Dec at 18:10 IST. Nothing was back-filled." : x.state}</td>
              <td data-label="Runs" className="n">{x.runs}{x.firstRun ? <div className="small muted">from {et(x.firstRun)}</div> : null}</td>
              <td data-label="Report">{x.report ? <Link href={`/review/reports/${x.report.id}`}>{x.report.status}{x.report.late ? " (late)" : ""}</Link> : x.state === "Missed" ? "Not sent" : x.state === "Recorded" ? "Not recorded" : "Due 30 min before open"}</td></tr>))}</tbody>
        </table>
      </section>

      <section className="block">
        <h2>Incidents</h2>
        {active.length === 0 ? <p className="muted">No open incidents.</p> : (
          <ul>{active.map((i) => <li key={i.id} style={{ marginBottom: 8 }}><strong>{i.kind.replace(/_/g, " ").toLowerCase()}</strong> · {i.severity} · opened {both(i.opened_at)}<div className="small">{i.detail}</div>{i.recoveredAt && <div className="small muted">Still open; the related service has succeeded since, at {both(i.recoveredAt)}.</div>}</li>)}</ul>
        )}
        {closed.length > 0 && <details><summary>Closed incidents ({closed.length})</summary><ul>{closed.map((i) => <li key={i.id}>{i.kind} · closed {both(i.closed_at)}</li>)}</ul></details>}
      </section>
    </Shell>
  );
}
