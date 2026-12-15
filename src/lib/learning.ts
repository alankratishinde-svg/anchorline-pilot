// Source-weight learning. One update per confirmed closed cycle, primary source only.
// new = clamp((8*w0 + sum(rewards incl. this)) / (8 + n + 1), 0.25, 0.98)
// w0 is the INITIAL prior; rewardsSoFar are prior scored outcomes for this source.

export function reward(netPnl: number): number {
  if (netPnl > 0) return 1;
  if (netPnl < 0) return 0;
  return 0.5;
}

export function updatedWeight(w0: number, rewardsSoFar: number[], thisReward: number): number {
  const n = rewardsSoFar.length;
  const sum = rewardsSoFar.reduce((a, b) => a + b, 0) + thisReward;
  const w = (8 * w0 + sum) / (8 + n + 1);
  return Math.round(Math.min(0.98, Math.max(0.25, w)) * 10000) / 10000;
}

/** Score = (materiality + directness + timing) / 6 * weight. */
export function score(m: number, d: number, t: number, weight: number): number {
  return Math.round(((m + d + t) / 6) * weight * 10000) / 10000;
}

export const THRESHOLD = 0.65;
