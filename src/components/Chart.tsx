import { usd, et } from "@/lib/format";

type Pt = { at: Date; value: number };

/** Equity over time. One observation = one point; gaps > 90 min break the line. Table alternative included. */
export function Chart({ points, baseline, label }: { points: Pt[]; baseline: number; label: string }) {
  if (!points.length) return <p className="muted">No confirmed broker snapshot yet.</p>;
  const W = 720, H = 220, P = 44;
  const t0 = points[0].at.getTime(), t1 = Math.max(points[points.length - 1].at.getTime(), t0 + 1);
  const vals = [...points.map((p) => p.value), baseline];
  const lo = Math.min(...vals), hi = Math.max(...vals), pad = Math.max((hi - lo) * 0.15, 50);
  const y = (v: number) => H - P / 2 - ((v - (lo - pad)) / (hi + pad - (lo - pad))) * (H - P);
  const x = (t: number) => P + ((t - t0) / (t1 - t0)) * (W - P * 1.5);
  const segs: Pt[][] = [];
  for (const p of points) {
    const last = segs[segs.length - 1];
    if (last && p.at.getTime() - last[last.length - 1].at.getTime() <= 90 * 60000) last.push(p); else segs.push([p]);
  }
  const lastPt = points[points.length - 1];
  return (
    <figure className="chart" style={{ margin: 0 }}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${label}. Last observation ${usd(lastPt.value)} at ${et(lastPt.at)}. Starting value ${usd(baseline)}.`}>
        <line className="axis" x1={P} x2={W - P / 2} y1={H - P / 2} y2={H - P / 2} />
        <line className="base" x1={P} x2={W - P / 2} y1={y(baseline)} y2={y(baseline)} />
        <text x={4} y={y(baseline) - 6} fontSize="11" fill="currentColor">Start {usd(baseline).replace(".00", "")}</text>
        {Math.abs(y(lastPt.value) - y(baseline)) > 16 && <text x={4} y={y(lastPt.value) + 4} fontSize="11" fill="currentColor">{usd(lastPt.value).replace(/\.\d\d$/, "")}</text>}
        {segs.map((s, i) => s.length > 1
          ? <polyline key={i} className="line" points={s.map((p) => `${x(p.at.getTime())},${y(p.value)}`).join(" ")} />
          : <circle key={i} className="pt" cx={x(s[0].at.getTime())} cy={y(s[0].value)} r={3.5} />)}
        <circle className="pt" cx={x(lastPt.at.getTime())} cy={y(lastPt.value)} r={4.5} />
        <text x={P} y={H - 4} fontSize="11" fill="currentColor">{et(points[0].at)}</text>
        <text x={W - P / 2} y={H - 4} fontSize="11" textAnchor="end" fill="currentColor">{et(lastPt.at)}</text>
      </svg>
      <details><summary className="small">Show values as a table</summary>
        <table className="records"><thead><tr><th>Time</th><th className="n">USD</th></tr></thead>
          <tbody>{points.filter((_, i) => i % Math.ceil(points.length / 40) === 0 || i === points.length - 1).map((p, i) => <tr key={i}><td data-label="Time">{et(p.at)}</td><td data-label="USD" className="n">{usd(p.value)}</td></tr>)}</tbody></table>
      </details>
    </figure>
  );
}
