import { describe, it, expect } from "vitest";
import { admit, nextCapacityAt, legacyPhysical, retryDecision, categorize, cooldownFrom, DAY_MS } from "@/lib/research/budget";

const now = new Date("2026-12-16T16:00:00Z");
const ts = (n: number, startMin = 0) => Array.from({ length: n }, (_, i) => new Date(Date.UTC(2026, 11, 16, 12, startMin + i)).toISOString());

describe("rolling cap (Critical)", () => {
  it("199 used → exactly one admission, then none", () => {
    const used = ts(199);
    const a = admit(used, 200, now, null);
    expect(a.ok).toBe(true);
    const b = admit([...used, now.toISOString()], 200, now, null);
    expect(b.ok).toBe(false);
  });
  it("200 and 202 used → none", () => {
    expect(admit(ts(200), 200, now, null).ok).toBe(false);
    expect(admit(ts(202), 200, now, null).ok).toBe(false);
  });
  it("at 202/200 the THIRD-oldest expiry admits one; first and second do not", () => {
    const used = ts(202);
    expect(nextCapacityAt(used, 200)).toBe(new Date(new Date(used[2]).getTime() + DAY_MS).toISOString());
    const afterFirst = new Date(new Date(used[0]).getTime() + DAY_MS + 1);
    expect(admit(used.filter((t) => new Date(t).getTime() + DAY_MS > afterFirst.getTime()), 200, afterFirst, null).ok).toBe(false);
    const afterThird = new Date(new Date(used[2]).getTime() + DAY_MS + 1);
    expect(admit(used.filter((t) => new Date(t).getTime() + DAY_MS > afterThird.getTime()), 200, afterThird, null).ok).toBe(true);
  });
  it("exact expiry boundary: a call at T is still counted at T+24h minus 1 ms", () => {
    const used = ts(200);
    const edge = new Date(new Date(used[0]).getTime() + DAY_MS - 1);
    expect(admit(used.filter((t) => new Date(t).getTime() + DAY_MS > edge.getTime()), 200, edge, null).ok).toBe(false);
  });
  it("provider cooldown blocks even with budget", () => {
    const a = admit(ts(10), 200, now, new Date(now.getTime() + 30_000).toISOString());
    expect(a).toMatchObject({ ok: false, reason: "rate_limited" });
  });
  it("legacy rows count 1 + retries physical calls (estimated)", () => {
    expect(legacyPhysical([{ at: "a", retries: 0 }, { at: "b", retries: 1 }])).toEqual(["a", "b", "b"]);
  });
});

describe("retry policy", () => {
  it("config errors, rate limits and timeouts never retry; invalid output and 5xx retry once", () => {
    expect(retryDecision({ category: "config_error" }, 1)).toBe("stop");
    expect(retryDecision({ category: "rate_limited" }, 1)).toBe("stop");
    expect(retryDecision({ category: "timeout" }, 1)).toBe("stop");
    expect(retryDecision({ category: "invalid_output" }, 1)).toBe("retry");
    expect(retryDecision({ category: "server_error" }, 2)).toBe("stop");
  });
  it("categorizes outcomes", () => {
    expect(categorize({ ok: false, status: 429, parsed: false })).toBe("rate_limited");
    expect(categorize({ ok: false, status: 404, parsed: false })).toBe("config_error");
    expect(categorize({ ok: false, error: "TimeoutError", parsed: false })).toBe("timeout");
    expect(categorize({ ok: true, status: 200, parsed: true })).toBe("ok");
  });
  it("Retry-After seconds and dates are honoured and bounded", () => {
    expect(cooldownFrom("30", now)).toBe(new Date(now.getTime() + 30_000).toISOString());
    expect(cooldownFrom(null, now)).toBe(new Date(now.getTime() + 60_000).toISOString());
    expect(cooldownFrom("999999", now)).toBe(new Date(now.getTime() + 3600_000).toISOString());
  });
});
