import { notFound } from "next/navigation";
import { requireRole } from "@/lib/auth";
import { one, q } from "@/lib/db";
import { appEnv } from "@/lib/config";
import { Shell } from "@/components/Shell";
import { both } from "@/lib/format";

/** The exact frozen content sent to Karthik, with delivery evidence. */
export default async function Report({ params }: PageProps<"/review/reports/[reportId]">) {
  const user = await requireRole(["reviewer"], "/review/reports");
  const { reportId } = await params;
  if (!/^\d+$/.test(reportId)) notFound();
  const r = await one(`select * from reports where id=$1 and env=$2`, [reportId, appEnv()]);
  if (!r) notFound();
  const attempts = await q(`select at, outcome from delivery_attempts where report_id=$1 order by at`, [r.id]);
  return (
    <Shell user={user} path="/review">
      <div className="eyebrow">Report · {r.type} · {String(r.session_date).slice(0, 10)} · {r.status}{r.late ? " · late" : ""}</div>
      <h1>{r.subject}</h1>
      <p className="muted small">Covers {both(r.cutoff_from)} → {both(r.cutoff_to)} · Message-ID <span className="mono">{r.message_id}</span></p>
      <pre style={{ whiteSpace: "pre-wrap", font: "15px/1.6 var(--font-title)", borderTop: "1px solid var(--rule)", paddingTop: 16 }}>{r.body_text}</pre>
      <h2>Delivery</h2>
      <ul>{attempts.map((a, i) => <li key={i}>{both(a.at)} · {a.outcome}</li>)}</ul>
    </Shell>
  );
}
