"use client";
// Simulation only: runs the production formula in the browser. No network, no storage.
import { useState } from "react";
import { updatedWeight, score, THRESHOLD } from "@/lib/learning";

type Src = { id: string; publisher: string; initial: number; rewards: number[]; current: number };
const pct = (w: number) => `${(w * 100).toFixed(2)}%`;

export function LearningSimulator({ sources }: { sources: Src[] }) {
  const [sid, setSid] = useState(sources[0]?.id ?? "");
  const [sim, setSim] = useState<number[]>([]);
  const [dims, setDims] = useState({ m: 2, d: 2, t: 1 });
  const s = sources.find((x) => x.id === sid);
  if (!s) return <p className="muted">No sources recorded.</p>;
  // Start from the REAL learned state: initial prior + recorded rewards, then hypothetical ones.
  const all = [...s.rewards, ...sim];
  const w = all.length === s.rewards.length ? s.current : updatedWeight(s.initial, all.slice(0, -1), all[all.length - 1]);
  const sc = score(dims.m, dims.d, dims.t, w);
  const before = score(dims.m, dims.d, dims.t, s.current);
  const add = (r: number) => setSim((x) => [...x, r]);

  return (
    <div className="sim" aria-label="Learning simulator">
      <p className="sim-flag"><strong>Simulation · Does not affect trading or recorded results</strong></p>
      <div className="filters">
        <label>Source<select value={sid} onChange={(e) => { setSid(e.target.value); setSim([]); }}>{sources.map((x) => <option key={x.id} value={x.id}>{x.publisher}</option>)}</select></label>
        {(["m", "d", "t"] as const).map((k) => (
          <label key={k}>{k === "m" ? "Materiality" : k === "d" ? "Directness" : "Timing"}
            <select value={dims[k]} onChange={(e) => setDims({ ...dims, [k]: Number(e.target.value) })}>{[0, 1, 2].map((v) => <option key={v} value={v}>{v}</option>)}</select>
          </label>
        ))}
      </div>
      <div className="seg" role="group" aria-label="Add a hypothetical closed trade" style={{ flexWrap: "wrap" }}>
        <button type="button" onClick={() => add(1)}>+ Profitable</button>
        <button type="button" onClick={() => add(0)}>+ Losing</button>
        <button type="button" onClick={() => add(0.5)}>+ Flat</button>
        <button type="button" onClick={() => setSim([])}>Reset</button>
      </div>
      <div className="kv-row" style={{ marginTop: 12 }}><span>Recorded weight now (initial {pct(s.initial)}, {s.rewards.length} recorded outcome{s.rewards.length === 1 ? "" : "s"})</span><span>{pct(s.current)}</span></div>
      <div className="kv-row"><span>Hypothetical outcomes added</span><span>{sim.length ? sim.map((r) => (r === 1 ? "profit" : r === 0 ? "loss" : "flat")).join(", ") : "none"}</span></div>
      <div className="kv-row"><span><strong>Hypothetical weight</strong></span><span><strong>{pct(w)}</strong></span></div>
      <div className="kv-row"><span>Score for ({dims.m}+{dims.d}+{dims.t})/6 × weight</span><span>{before.toFixed(4)} → <strong>{sc.toFixed(4)}</strong></span></div>
      <p aria-live="polite" style={{ marginTop: 8 }}>
        <span className={`flag ${sc >= THRESHOLD ? "" : "down"}`}>{sc >= THRESHOLD ? "Clears" : "Below"} the {THRESHOLD} research threshold</span>
        {(before >= THRESHOLD) !== (sc >= THRESHOLD) ? <strong> · eligibility changed by these hypothetical outcomes</strong> : null}
      </p>
      <p className="small muted">Other entry checks (evidence, direction, time left, risk limits) still apply in the real system. Nothing here is saved.</p>
    </div>
  );
}
