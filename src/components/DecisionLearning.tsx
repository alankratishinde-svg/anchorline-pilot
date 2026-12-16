import Link from "next/link";
import { decisionLearning } from "@/lib/views/learning";
import { THRESHOLD } from "@/lib/learning";

const pct = (w: number | null | undefined) => (w === null || w === undefined ? "—" : `${(w * 100).toFixed(2)}%`);

/** "How learning influenced this decision": original vs applied source weight, read-only. */
export async function DecisionLearning({ env, decisionId }: { env: string; decisionId: number }) {
  const x = await decisionLearning(env, decisionId).catch(() => null);
  if (!x) return null;
  return (
    <details className="block" style={{ marginTop: 20 }}>
      <summary><h2 className="h3" style={{ margin: 0 }}>How learning influenced this decision</h2></summary>
      <div className="step-body">
        {x.impact === "unscored_technical" ? <p>This decision was an unscored technical outcome, so no weight comparison applies.</p> :
         x.original === null ? <p>Comparison unavailable: the stored memo lacks the scores needed to recompute it.</p> : <>
          <div className="kv-row"><span>Source</span><span>{x.publisher} · version {x.versionId ?? "—"}{x.versionCycle ? ` (after cycle ${x.versionCycle})` : " (initial weight)"}</span></div>
          <div className="kv-row"><span>Original weight → applied weight</span><span>{pct(x.initialWeight)} → {pct(x.weightAtDecision)}</span></div>
          <div className="kv-row"><span>Original score → actual score</span><span>{x.original.toFixed(4)} → {x.actual!.toFixed(4)} (Δ {(x.actual! - x.original).toFixed(4)})</span></div>
          <div className="kv-row"><span>Eligibility impact (threshold {THRESHOLD})</span><span>{({ eligible_both: "None · eligible either way", ineligible_both: "None · ineligible either way", became_eligible: "Became eligible through learning", became_ineligible: "Became ineligible through learning", score_changed_same_eligibility: "Score changed, eligibility unchanged", insufficient_evidence: "Cannot be determined from stored records" } as Record<string, string>)[x.impact]}</span></div>
          {x.versionCycle === null && <p className="small">No learning had happened when this decision was made: it used the source&apos;s initial weight.</p>}
          <p className="small"><Link href="/review/learning">Learning &amp; Adaptation</Link></p>
        </>}
      </div>
    </details>
  );
}
