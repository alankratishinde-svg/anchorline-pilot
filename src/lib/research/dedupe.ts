// Story normalisation and event clustering. Pure.
import { createHash } from "node:crypto";

export function canonicalUrl(u: string): string {
  try {
    const url = new URL(u);
    url.hash = "";
    for (const k of [...url.searchParams.keys()]) if (/^(utm_|ref|cmp|src)/i.test(k)) url.searchParams.delete(k);
    url.hostname = url.hostname.replace(/^www\./, "");
    return url.toString().replace(/\/$/, "");
  } catch { return u; }
}

export const sha = (s: string) => createHash("sha256").update(s).digest("hex");

const STOP = new Set(["the", "a", "an", "of", "to", "and", "in", "for", "on", "its", "inc", "corp", "co", "says", "report", "reports", "shares", "stock"]);
export function tokens(title: string): Set<string> {
  return new Set(title.toLowerCase().replace(/[^a-z0-9$%. ]/g, " ").split(/\s+/).filter((w) => w && !STOP.has(w)));
}
export function jaccard(a: Set<string>, b: Set<string>): number {
  let i = 0;
  for (const x of a) if (b.has(x)) i++;
  return i / (a.size + b.size - i || 1);
}

/** Same ticker, titles >= 0.5 similar or sharing all numbers => same event. */
export function sameEvent(t1: string, t2: string): boolean {
  const nums = (t: string) => (t.match(/\d+(?:\.\d+)?/g) ?? []).filter((n) => !/^20\d\d$/.test(n) && n.length >= 2);
  const [a, b] = [nums(t1), nums(t2)].sort((x, y) => x.length - y.length);
  // Conservative: shared material figures => same event (risk: fewer trades, never duplicates).
  if (a.length && a.every((n) => b.includes(n))) return true;
  return jaccard(tokens(t1), tokens(t2)) >= 0.5;
}

/** Publication must be observable, not future, and fresh: within 24h, or since prior regular close, max 96h. */
export function freshness(publishedAt: Date, now: Date, priorCloseAt: Date | null): { ok: boolean; why?: string } {
  if (publishedAt > now) return { ok: false, why: "FUTURE_TIMESTAMP" };
  const ageH = (now.getTime() - publishedAt.getTime()) / 3.6e6;
  if (ageH > 96) return { ok: false, why: "STALE" };
  if (ageH <= 24) return { ok: true };
  if (priorCloseAt && publishedAt >= priorCloseAt) return { ok: true };
  return { ok: false, why: "STALE" };
}
