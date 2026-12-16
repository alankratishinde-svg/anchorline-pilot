import { requireRole } from "@/lib/auth";
import { q } from "@/lib/db";
import { appEnv } from "@/lib/config";
import { Shell } from "@/components/Shell";
import { both } from "@/lib/format";

const LABEL: Record<string, string> = { applied: "applied changes", ambiguous: "unclear, held for clarification", invalid: "refused (outside the mandate)", unsupported: "unsupported", duplicate: "duplicates", informational: "no instruction", unauthorized: "not from the authorized sender" };

export default async function Policy() {
  const user = await requireRole(["reviewer"], "/review/policy");
  const env = appEnv();
  const versions = await q(`select p.*, m.received_at mrec, m.detected_at from policies p left join messages m on m.id=p.message_id where p.env=$1 order by version desc`, [env]);
  const msgs = await q(`select id, received_at, detected_at, auth_verdict, classification, reason from messages where env=$1 and classification<>'self_test' order by received_at desc limit 200`, [env]);
  const active = versions.find((v) => v.status === "active");
  const rules = { cap: 0.1, capStrict: false, maxHoldSessions: 3, cashReserveUsd: 0, entriesPausedUntil: null, blockedSymbols: [], ...(active?.rules ?? {}) };
  const ORDER = ["applied", "ambiguous", "invalid", "unsupported", "duplicate", "informational", "unauthorized"];
  const groups = ORDER.map((k) => [k, msgs.filter((m) => m.classification === k)] as const).filter(([, l]) => l.length);
  return (
    <Shell user={user} path="/review/policy">
      <div className="eyebrow">Karthik · emailed changes to the pilot's conditions</div>
      <h1>Policy</h1>
      <p className="lede">Only verified mail from the authorized address can change conditions, and only within the assignment ceiling (≤10% per stock, ≤3 sessions, cash positive). Private mail is never shown; only the system's classification and reason.</p>

      <section className="block">
        <h2>Active now: v{active?.version ?? 1}</h2>
        <div className="grid cols-4" style={{ marginTop: 10 }}>
          <div className="stat"><div className="k">Per-stock limit</div><div className="v">{rules.capStrict ? "< " : "≤ "}{(rules.cap * 100).toFixed(0)}%</div></div>
          <div className="stat"><div className="k">Hold at most</div><div className="v">{rules.maxHoldSessions} sessions</div></div>
          <div className="stat"><div className="k">Cash reserve</div><div className="v">{rules.cashReserveUsd ? `$${rules.cashReserveUsd.toLocaleString("en-US")}` : "Default"}</div><div className="s">Default: the larger of $1,000 and 1% of equity</div></div>
          <div className="stat"><div className="k">New purchases</div><div className="v">{rules.entriesPausedUntil ? "Paused" : "Allowed"}</div>{rules.blockedSymbols?.length ? <div className="s">Blocked: {rules.blockedSymbols.map((b: { symbol: string }) => b.symbol).join(", ")}</div> : null}</div>
        </div>
        <p className="small muted">Effective {active?.effective_at ? both(active.effective_at) : "from pilot start (assignment defaults)"}.</p>
      </section>

      <section className="block">
        <h2>Changes</h2>
        {versions.filter((v) => v.version > 1).length === 0 ? <p className="muted">No emailed change has been applied yet. v1 is the assignment default.</p> :
          <table className="records"><thead><tr><th>Version</th><th>Before → after</th><th>Received</th><th>Effective</th><th>Applied</th><th>Status</th></tr></thead>
            <tbody>{versions.filter((v) => v.version > 1).map((v) => <tr key={v.id}><td data-label="Version">v{v.version}</td><td data-label="Change">{(v.diff as { text: string }[]).map((d) => d.text).join("; ")}</td><td data-label="Received">{both(v.received_at)}</td><td data-label="Effective">{both(v.effective_at)}</td><td data-label="Applied">{both(v.applied_at)}{v.received_at ? <div className="muted small">detected {Math.round((new Date(v.applied_at).getTime() - new Date(v.received_at).getTime()) / 60000)} min after receipt</div> : null}</td><td data-label="Status">{v.status}</td></tr>)}</tbody></table>}
      </section>

      <section className="block">
        <h2>Mail received during the pilot</h2>
        {msgs.length === 0 ? <p className="muted">No mail received in the pilot window yet.</p> : <>
          <p className="small muted">{msgs.length} message(s): {groups.map(([k, list]) => `${list.length} ${LABEL[k] ?? k}`).join(" · ")}.</p>
          {groups.map(([k, list]) => (
            <details key={k} open={k === "applied" || k === "ambiguous"}>
              <summary>{LABEL[k] ?? k} ({list.length})</summary>
              <table className="records"><thead><tr><th>Received</th><th>Sender check</th><th>Recorded response</th></tr></thead>
                <tbody>{list.map((m) => <tr key={m.id}><td data-label="Received">{both(m.received_at)}</td><td data-label="Sender">{m.auth_verdict === "trusted" ? "Verified sender" : "Not the authorized sender"}</td><td data-label="Response" className="small">{m.reason}</td></tr>)}</tbody></table>
            </details>))}
        </>}
      </section>
    </Shell>
  );
}
