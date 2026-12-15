import { describe, it, expect } from "vitest";
import { verifySender } from "@/lib/mailauth";
import { updatedWeight, reward } from "@/lib/learning";
import { validateMemo, type ResearchInput } from "@/lib/research/validate";
import { sameEvent, freshness } from "@/lib/research/dedupe";

const A = "squad_1@pg27.mesaschool.co", D = "pg27.mesaschool.co";
const good = "mx.google.com; dkim=pass header.i=@pg27.mesaschool.co; spf=pass; dmarc=pass (p=NONE) header.from=pg27.mesaschool.co";

describe("sender verification (Critical)", () => {
  it("authorized + dmarc pass trusted", () => expect(verifySender(`Karthik <${A}>`, [good], A, D).trusted).toBe(true));
  it("spoofed display name rejected", () => expect(verifySender(`"${A}" <evil@x.com>`, [good], A, D).trusted).toBe(false));
  it("wrong sender rejected", () => expect(verifySender("other@pg27.mesaschool.co", [good], A, D).trusted).toBe(false));
  it("forged lower Authentication-Results ignored", () => {
    const top = "mx.google.com; dkim=none; spf=fail; dmarc=fail header.from=pg27.mesaschool.co";
    expect(verifySender(A, [top, good], A, D).trusted).toBe(false);
  });
  it("non-google authserv rejected", () => expect(verifySender(A, [good.replace("mx.google.com", "evil.com")], A, D).trusted).toBe(false));
  it("missing results quarantined", () => expect(verifySender(A, [], A, D).trusted).toBe(false));
});

describe("learning", () => {
  it("five repeats and a loss -> one update 0.90 -> 0.80", () => {
    expect(updatedWeight(0.9, [], reward(-12))).toBe(0.8);
  });
  it("bounded", () => expect(updatedWeight(0.98, Array(50).fill(1), 1)).toBeLessThanOrEqual(0.98));
});

const input: ResearchInput = {
  eventId: "e1", asOfUTC: "2026-12-15T13:00:00Z", tickerCandidates: ["EXM"], priorFacts: [], remainingSessions: 3,
  sources: [{ id: "s1", publisher: "EXM Inc (fixture)", publishedAt: "2026-12-15T12:00:00Z", excerpt: "EXM raises outlook. We now expect $115m, previously $100m. Operating profit guidance." }],
};
const memo = {
  eventId: "e1", ticker: "EXM", eventType: "guidance_raise", change: "FY operating profit guidance raised", priorValue: "$100m", newValue: "$115m",
  evidence: [{ sourceId: "s1", quote: "We now expect $115m, previously $100m." }], companyImpact: "Higher expected earnings", horizonSessions: 1,
  direction: "positive", materiality: 2, directness: 2, timing: 2, counterRisk: "May have been anticipated", action: "consider", reason: "15% guidance raise",
};

describe("research validation (Critical)", () => {
  it("EXM fixture eligible at 0.90", () => {
    const v = validateMemo(memo, input, 0.9, false);
    expect(v).toMatchObject({ action: "consider", score: 0.9 });
  });
  it("fabricated quote rejected", () => expect(validateMemo({ ...memo, evidence: [{ sourceId: "s1", quote: "We now expect $150m this year." }] }, input, 0.9, false).code).toBe("FABRICATED_EVIDENCE"));
  it("fabricated price/number rejected", () => expect(validateMemo({ ...memo, newValue: "$130m" }, input, 0.9, false).code).toBe("FABRICATED_NUMBER"));
  it("ticker conflict rejected", () => expect(validateMemo({ ...memo, ticker: "TSLA" }, input, 0.9, false).code).toBe("TICKER_CONFLICT"));
  it("extra field (e.g. quantity) rejected", () => expect(validateMemo({ ...memo, quantity: 1000 }, input, 0.9, false).code).toBe("INVALID_OUTPUT"));
  it("weak signal skipped", () => expect(validateMemo({ ...memo, timing: 0 }, input, 0.9, false).code).toBe("WEAK_SIGNAL"));
  it("Benzinga weight 0.75 with 5/6 below threshold", () => expect(validateMemo({ ...memo, timing: 1 }, input, 0.75, false).code).toBe("BELOW_THRESHOLD"));
  it("final day needs intraday thesis", () => expect(validateMemo({ ...memo, horizonSessions: 2 }, input, 0.9, true).code).toBe("NO_TIME"));
  it("syndicated repeats collapse", () => {
    expect(sameEvent("EXM raises full-year profit guidance to $115m", "EXM Lifts FY Operating Profit Outlook To $115m From $100m")).toBe(true);
  });
  it("future and stale timestamps rejected", () => {
    const now = new Date("2026-12-15T13:00:00Z");
    expect(freshness(new Date("2026-12-15T14:00:00Z"), now, null).ok).toBe(false);
    expect(freshness(new Date("2026-12-10T14:00:00Z"), now, null).ok).toBe(false);
  });
});

import { issuerMatches } from "@/lib/research/dedupe";
describe("issuer/listing match (Critical)", () => {
  it("UK Smiths Group news vs US SMIN ETF refused", () => expect(issuerMatches("iShares MSCI India Small-Cap ETF", "Smiths Group divests John Crane asbestos liabilities").ok).toBe(false));
  it("HighPeak news vs HighPeak listing accepted", () => expect(issuerMatches("HighPeak Energy, Inc. Common Stock", "HighPeak Energy enters $200 million partnership").ok).toBe(true));
  it("name absent refused", () => expect(issuerMatches("Smith Micro Software, Inc.", "Smiths Group divests liabilities").ok).toBe(false));
});
