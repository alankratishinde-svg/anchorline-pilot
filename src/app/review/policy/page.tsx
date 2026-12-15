import { requireRole } from "@/lib/auth";
import { q } from "@/lib/db";
import { appEnv } from "@/lib/config";
import { Shell } from "@/components/Shell";
import { both } from "@/lib/format";

export default async function Policy() {
  const user = await requireRole(["reviewer"], "/review/policy");
  const env = appEnv();
  const versions = await q(`select p.*, m.received_at mrec, m.detected_at from policies p left join messages m on m.id=p.message_id where p.env=$1 order by version desc`, [env]);
  const msgs = await q(`select id, received_at, detected_at, auth_verdict, classification, reason from messages where env=$1 and classification<>'self_test' order by received_at desc limit 100`, [env]);
  return (
    <Shell user={user} path="/review/policy">
      <div className="eyebrow">Karthik · emailed changes to the pilot's conditions</div>
      <h1>Policy history</h1>
      <p className="lede">Only verified mail from the authorized address can change conditions, and only within the assignment ceiling (≤10% per stock, ≤3 sessions, cash positive). Raw private mail is not shown.</p>
      <section className="block">
        <h2>Versions</h2>
        {versions.length === 0 ? <p>v1 (assignment defaults) active: 10% per stock, sell within 3 sessions, cash reserve max($1,000, 1% of equity). No emailed changes yet.</p> :
          <table className="records"><thead><tr><th>Version</th><th>Change</th><th>Received</th><th>Effective</th><th>Applied</th><th>Status</th></tr></thead>
            <tbody>{versions.map((v) => <tr key={v.id}><td data-label="Version">v{v.version}</td><td data-label="Change">{(v.diff as { text: string }[]).map((d) => d.text).join("; ") || "assignment defaults"}</td><td data-label="Received">{both(v.received_at)}</td><td data-label="Effective">{both(v.effective_at)}</td><td data-label="Applied">{both(v.applied_at)}{v.received_at ? <div className="muted small">lag {Math.round((new Date(v.applied_at).getTime() - new Date(v.received_at).getTime()) / 60000)} min</div> : null}</td><td data-label="Status">{v.status}</td></tr>)}</tbody></table>}
      </section>
      <section className="block">
        <h2>Messages received</h2>
        {msgs.length === 0 ? <p className="muted">No mail received in the pilot window yet.</p> :
          <table className="records"><thead><tr><th>Received</th><th>Sender check</th><th>Classification</th><th>Reason</th></tr></thead>
            <tbody>{msgs.map((m) => <tr key={m.id}><td data-label="Received">{both(m.received_at)}</td><td data-label="Sender">{m.auth_verdict}</td><td data-label="Class">{m.classification}</td><td data-label="Reason" className="small">{m.reason}</td></tr>)}</tbody></table>}
      </section>
    </Shell>
  );
}
