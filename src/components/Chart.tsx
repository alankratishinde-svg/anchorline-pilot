import { usd, et } from "@/lib/format";
import { ChartClient } from "./ChartClient";

type Pt = { at: Date; value: number };

/**
 * Value over time. One observation = one point; gaps over 90 minutes break the line.
 * Only these points reach the client. Markers are passed by reviewer pages only.
 */
export function Chart({ points, baseline, label, markers }: { points: Pt[]; baseline: number; label: string; markers?: { at: Date; label: string; kind: "buy" | "sell" }[] }) {
  if (!points.length) return <p className="muted">No confirmed broker snapshot yet.</p>;
  const step = Math.ceil(points.length / 40);
  return (
    <>
      <ChartClient points={points.map((p) => ({ t: p.at.getTime(), v: p.value }))} baseline={baseline} label={label} markers={markers?.map((m) => ({ t: m.at.getTime(), label: m.label, kind: m.kind }))} />
      <details>
        <summary className="small">Show values as a table{step > 1 ? ` (every ${step}th of ${points.length} observations)` : ""}</summary>
        <table className="records">
          <thead><tr><th>Time</th><th className="n">USD</th></tr></thead>
          <tbody>{points.filter((_, i) => i % step === 0 || i === points.length - 1).map((p, i) => <tr key={i}><td data-label="Time">{et(p.at)}</td><td data-label="USD" className="n">{usd(p.value)}</td></tr>)}</tbody>
        </table>
      </details>
    </>
  );
}
