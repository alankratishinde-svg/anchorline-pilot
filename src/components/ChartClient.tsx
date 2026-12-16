"use client";
import { useEffect, useRef, useState } from "react";

type Pt = { t: number; v: number };
type Marker = { t: number; label: string; kind: "buy" | "sell" };

const fmtUsd = (n: number) => `${n < 0 ? "−" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtPct = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : "±"}${Math.abs(n).toFixed(2)}%`;
const fmtT = (t: number, tz: string) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(t));

/** Coordinates are CSS pixels of the measured width, so labels stay 12px on every screen. */
export function ChartClient({ points, baseline, label, markers = [] }: { points: Pt[]; baseline: number; label: string; markers?: Marker[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(720);
  const [mode, setMode] = useState<"usd" | "pct">("usd");
  const [i, setI] = useState<number | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(260, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const val = (v: number) => (mode === "usd" ? v : ((v - baseline) / baseline) * 100);
  const narrow = w < 480;
  const H = narrow ? 200 : 240, L = narrow ? 70 : 84, R = 12, T = 14, B = 30;
  const t0 = points[0].t, t1 = Math.max(points[points.length - 1].t, t0 + 1);
  const ys = [...points.map((p) => val(p.v)), val(baseline)];
  let lo = Math.min(...ys), hi = Math.max(...ys);
  const span = hi - lo || (mode === "usd" ? 100 : 0.1);
  lo -= span * 0.15; hi += span * 0.15;
  const x = (t: number) => L + ((t - t0) / (t1 - t0)) * (w - L - R);
  const y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const nTicks = narrow ? 3 : 5;
  const ticks = Array.from({ length: nTicks }, (_, k) => lo + ((hi - lo) * k) / (nTicks - 1));
  const segs: Pt[][] = [];
  for (const p of points) {
    const last = segs[segs.length - 1];
    if (last && p.t - last[last.length - 1].t <= 90 * 60000) last.push(p); else segs.push([p]);
  }
  const fmt = (v: number) => (mode === "usd" ? fmtUsd(v) : fmtPct(v));
  const tick = (v: number) => (mode === "usd" ? fmtUsd(v).replace(/\.\d\d$/, "") : fmtPct(v));
  const sel = i === null ? null : points[i];
  const last = points[points.length - 1];

  return (
    <figure className="chart" style={{ margin: 0 }}>
      <div className="no-print" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <span className="small muted">{fmtT(t0, "America/New_York")} ET to {fmtT(last.t, "America/New_York")} ET · {points.length} observation{points.length === 1 ? "" : "s"}</span>
        <div className="seg" role="group" aria-label="Chart units">
          <button type="button" aria-pressed={mode === "usd"} onClick={() => setMode("usd")}>USD</button>
          <button type="button" aria-pressed={mode === "pct"} onClick={() => setMode("pct")}>Return %</button>
        </div>
      </div>
      <div ref={ref} style={{ width: "100%" }}>
        <svg width={w} height={H} role="img" tabIndex={0}
          aria-label={`${label} in ${mode === "usd" ? "US dollars" : "percent return"}. Latest ${fmt(val(last.v))} at ${fmtT(last.t, "America/New_York")} ET. Start ${fmt(val(baseline))}. Use the left and right arrow keys to read points.`}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight") setI((k) => Math.min(points.length - 1, (k ?? -1) + 1));
            if (e.key === "ArrowLeft") setI((k) => Math.max(0, (k ?? points.length) - 1));
            if (e.key === "Escape") setI(null);
          }}
          onPointerMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            const tx = t0 + ((e.clientX - r.left - L) / (w - L - R)) * (t1 - t0);
            let best = 0;
            points.forEach((p, k) => { if (Math.abs(p.t - tx) < Math.abs(points[best].t - tx)) best = k; });
            setI(best);
          }}
          onPointerLeave={() => setI(null)}>
          {ticks.map((tv, k) => (
            <g key={k}>
              <line x1={L} x2={w - R} y1={y(tv)} y2={y(tv)} className="axis" strokeOpacity={0.35} />
              <text x={L - 6} y={y(tv) + 4} fontSize="12" textAnchor="end" fill="currentColor">{tick(tv)}</text>
            </g>
          ))}
          <line className="base" x1={L} x2={w - R} y1={y(val(baseline))} y2={y(val(baseline))} />
          <text x={w - R} y={y(val(baseline)) - 5} fontSize="12" textAnchor="end" fill="currentColor">Start</text>
          {segs.map((s, k) => s.length > 1
            ? <polyline key={k} className="line" points={s.map((p) => `${x(p.t)},${y(val(p.v))}`).join(" ")} />
            : <circle key={k} className="pt" cx={x(s[0].t)} cy={y(val(s[0].v))} r={3.5} />)}
          {markers.map((m, k) => (
            <g key={k}>
              <line x1={x(m.t)} x2={x(m.t)} y1={T} y2={H - B} stroke="currentColor" strokeDasharray="2 3" />
              <text x={x(m.t) + 3} y={T + 10} fontSize="12" fill="currentColor">{m.kind === "buy" ? "▲" : "▼"} {m.label}</text>
            </g>
          ))}
          <circle className="pt" cx={x(last.t)} cy={y(val(last.v))} r={4.5} />
          <text x={L} y={H - 8} fontSize="12" fill="currentColor">{fmtT(t0, "America/New_York")}</text>
          <text x={w - R} y={H - 8} fontSize="12" textAnchor="end" fill="currentColor">{fmtT(last.t, "America/New_York")}</text>
          {sel && (
            <g>
              <line x1={x(sel.t)} x2={x(sel.t)} y1={T} y2={H - B} stroke="currentColor" />
              <circle cx={x(sel.t)} cy={y(val(sel.v))} r={5} fill="var(--paper)" stroke="currentColor" strokeWidth={2} />
            </g>
          )}
        </svg>
      </div>
      <p className="small num" aria-live="polite" style={{ minHeight: 20 }}>
        {sel ? `${fmt(val(sel.v))} · ${fmtT(sel.t, "America/New_York")} ET · ${fmtT(sel.t, "Asia/Kolkata")} IST` : `Latest ${fmt(val(last.v))} · ${fmtT(last.t, "America/New_York")} ET · ${fmtT(last.t, "Asia/Kolkata")} IST`}
      </p>
    </figure>
  );
}
