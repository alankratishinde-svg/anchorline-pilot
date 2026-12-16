import Link from "next/link";
import { requireRole } from "@/lib/auth";
import { q } from "@/lib/db";
import { appEnv } from "@/lib/config";
import { Shell } from "@/components/Shell";
import { sessionsReport } from "@/lib/views/data";
import { both } from "@/lib/format";

const STATUS: Record<string, string> = { queued: "Queued, not yet sent", accepted: "Accepted by mail server; awaiting Sent-folder check", confirmed: "Confirmed in the Sent folder", failed: "Failed" };

export default async function Reports() {
  const user = await requireRole(["reviewer"], "/review/reports");
  const env = appEnv();
  const [sessions, reports] = await Promise.all([
    sessionsReport(env),
    q(`select r.id, r.session_date::text d, r.type, r.status, r.late, r.cutoff_from, r.cutoff_to, r.created_at,
         (select min(at) from delivery_attempts a where a.report_id=r.id and a.outcome in ('accepted','confirmed_in_sent')) sent_at,
         (select count(*)::int from delivery_attempts a where a.report_id=r.id) attempts,
         (select count(distinct ri.cycle_id)::int from report_items ri where ri.report_id=r.id and ri.cycle_id is not null) cycles
       from reports r where r.env=$1 order by r.created_at desc`, [env]),
  ]);
  return (
    <Shell user={user} path="/review/reports">
      <div className="eyebrow">Karthik · what the system told you</div>
      <h1>Reports</h1>
      <p className="lede">One pre-open report per session, frozen at its cutoff (35 minutes before the open) and sent 30 minutes before. Each covers confirmed activity since the previous cutoff. A trade filled after a cutoff appears in the next report. This page only reads; nothing here sends mail.</p>

      <section className="block">
        <h2>By session</h2>
        <table className="records">
          <thead><tr><th>Session (ET)</th><th>Pre-open report</th><th>Covers</th><th>Sent</th><th className="n">Trades linked</th></tr></thead>
          <tbody>{sessions.map((s) => {
            const r = reports.find((x) => x.d === s.date && x.type === "preopen");
            return (
              <tr key={s.date}>
                <td data-label="Session">{s.date}</td>
                <td data-label="Report">{r ? <><Link href={`/review/reports/${r.id}`}>{STATUS[r.status] ?? r.status}</Link>{r.late ? <div className="small"><strong>Late</strong></div> : null}</> : s.state === "Missed" ? "Missed: system not yet live" : s.state === "Recorded" ? "Not recorded" : s.state === "Current" ? "Due 30 min before open" : "Upcoming"}</td>
                <td data-label="Covers" className="small">{r ? <>{both(r.cutoff_from)} → {both(r.cutoff_to)}</> : "—"}</td>
                <td data-label="Sent" className="small">{r?.sent_at ? both(r.sent_at) : r ? `${r.attempts} attempt(s)` : "—"}</td>
                <td data-label="Trades" className="n">{r ? r.cycles : "—"}</td>
              </tr>);
          })}</tbody>
        </table>
      </section>
      {reports.some((r) => r.type === "final") && (
        <section className="block">
          <h2>Final recap</h2>
          <ul>{reports.filter((r) => r.type === "final").map((r) => <li key={r.id}><Link href={`/review/reports/${r.id}`}>{r.d} final recap</Link> · {STATUS[r.status] ?? r.status}</li>)}</ul>
        </section>
      )}
    </Shell>
  );
}
