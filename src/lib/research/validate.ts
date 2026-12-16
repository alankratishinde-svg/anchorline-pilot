// Deterministic validation of the research model's memo. Pure.
// The model proposes; this decides whether the proposal is even admissible.
import { z } from "zod";
import { score, THRESHOLD } from "../learning";

/** Shared contract: the prompt and the validator read the same limits (parity-tested). */
export const LIMITS = { eventType: 120, change: 500, value: 60, quote: 400, companyImpact: 600, counterRisk: 400, reason: 600 } as const;

export const Memo = z.object({
  eventId: z.string(),
  ticker: z.string(),
  eventType: z.string().max(LIMITS.eventType),
  change: z.string().max(LIMITS.change),
  priorValue: z.string().max(LIMITS.value).nullable(),
  newValue: z.string().max(LIMITS.value).nullable(),
  evidence: z.array(z.object({ sourceId: z.string(), quote: z.string().min(8).max(LIMITS.quote) })).min(1).max(3),
  companyImpact: z.string().max(LIMITS.companyImpact),
  horizonSessions: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  direction: z.enum(["positive", "negative", "unclear"]),
  materiality: z.union([z.literal(0), z.literal(1), z.literal(2)]),
  directness: z.union([z.literal(0), z.literal(1), z.literal(2)]),
  timing: z.union([z.literal(0), z.literal(1), z.literal(2)]),
  counterRisk: z.string().max(LIMITS.counterRisk),
  action: z.enum(["consider", "skip"]),
  reason: z.string().max(LIMITS.reason),
}).strict();
export type Memo = z.infer<typeof Memo>;

export type ResearchInput = {
  eventId: string;
  asOfUTC: string;
  tickerCandidates: string[];
  priorFacts: string[];
  sources: { id: string; publisher: string; publishedAt: string; excerpt: string }[];
  remainingSessions: number;
};

const norm = (s: string) => s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim().toLowerCase();

export type Verdict = { action: "consider" | "skip"; code: string; score: number; reason: string };

export function validateMemo(raw: unknown, input: ResearchInput, weight: number, finalDay: boolean): Verdict {
  const parsed = Memo.safeParse(raw);
  if (!parsed.success) return { action: "skip", code: "INVALID_OUTPUT", score: 0, reason: `schema: ${parsed.error.issues[0]?.path.join(".") || "root"}: ${parsed.error.issues[0]?.message ?? "invalid"}` };
  const m = parsed.data;
  if (m.eventId !== input.eventId) return { action: "skip", code: "INVALID_OUTPUT", score: 0, reason: "eventId mismatch" };
  if (!input.tickerCandidates.includes(m.ticker)) return { action: "skip", code: "TICKER_CONFLICT", score: 0, reason: `ticker ${m.ticker} not among candidates` };
  const byId = new Map(input.sources.map((s) => [s.id, s]));
  for (const e of m.evidence) {
    const src = byId.get(e.sourceId);
    if (!src) return { action: "skip", code: "FABRICATED_EVIDENCE", score: 0, reason: `unknown source ${e.sourceId}` };
    if (!norm(src.excerpt).includes(norm(e.quote))) return { action: "skip", code: "FABRICATED_EVIDENCE", score: 0, reason: "quote not found verbatim in source" };
  }
  // Every number the memo claims as new/prior value must appear in the quoted evidence.
  const quoted = norm(m.evidence.map((e) => e.quote).join(" "));
  for (const v of [m.newValue, m.priorValue]) {
    if (!v) continue;
    const nums = v.match(/\d+(?:[.,]\d+)?/g) ?? [];
    for (const n of nums) if (!quoted.includes(n.replace(",", "")) && !quoted.includes(n))
      return { action: "skip", code: "FABRICATED_NUMBER", score: 0, reason: `value ${n} not in quoted evidence` };
  }
  const s = score(m.materiality, m.directness, m.timing, weight);
  if (m.action !== "consider") return { action: "skip", code: "MODEL_SKIP", score: s, reason: m.reason };
  if (m.direction !== "positive") return { action: "skip", code: "NOT_POSITIVE", score: s, reason: `direction ${m.direction}; long-only mandate` };
  if (m.materiality < 1 || m.directness < 1 || m.timing < 1) return { action: "skip", code: "WEAK_SIGNAL", score: s, reason: "a scoring dimension is 0" };
  if (s < THRESHOLD) return { action: "skip", code: "BELOW_THRESHOLD", score: s, reason: `score ${s.toFixed(2)} < ${THRESHOLD}` };
  if (m.horizonSessions > input.remainingSessions) return { action: "skip", code: "NO_TIME", score: s, reason: `horizon ${m.horizonSessions} > ${input.remainingSessions} sessions left` };
  if (finalDay && m.horizonSessions !== 1) return { action: "skip", code: "NO_TIME", score: s, reason: "final day requires an intraday thesis" };
  return { action: "consider", code: "ELIGIBLE", score: s, reason: m.reason };
}
