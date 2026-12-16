import { describe, it, expect } from "vitest";
import { serviceStatus, marketPhase, heartbeat, entryState, overall, type Job } from "@/lib/views/status";

const now = new Date("2026-12-16T11:00:00Z"); // 06:00 ET, before the 07:30 ET window
const ok = (name: string, at = "2026-12-16T10:59:30Z"): Job => ({ name, last_attempt: at, last_success: at, last_error: null });
const old = (name: string): Job => ({ name, last_attempt: "2026-12-15T20:59:10Z", last_success: "2026-12-15T20:59:10Z", last_error: null });

describe("system status semantics", () => {
  it("overnight: news/research idle is scheduled standby, not degraded", () => {
    const s = serviceStatus([ok("reconcile"), ok("exits"), ok("inbox"), ok("reports"), old("news"), old("research"), old("entries")], now);
    expect(s.find((x) => x.key === "news")!.health).toBe("standby");
    expect(overall(s, { ok: true }).health).toBe("standby");
  });
  it("inside the window a stale news job is degraded", () => {
    const inWin = new Date("2026-12-16T15:00:00Z"); // 10:00 ET
    const s = serviceStatus([ok("reconcile", "2026-12-16T14:59:30Z"), old("news")], inWin);
    expect(s.find((x) => x.key === "news")!.health).toBe("degraded");
  });
  it("a real failure is degraded even overnight", () => {
    const s = serviceStatus([{ name: "inbox", last_attempt: "2026-12-16T10:59:00Z", last_success: "2026-12-16T10:55:00Z", last_error: "Too many simultaneous connections" }], now);
    expect(s.find((x) => x.key === "inbox")!.health).toBe("degraded");
  });
  it("a newer success clears the failing label", () => {
    const s = serviceStatus([{ name: "inbox", last_attempt: "2026-12-16T10:59:00Z", last_success: "2026-12-16T10:59:00Z", last_error: null }], now);
    expect(s.find((x) => x.key === "inbox")!.health).toBe("operational");
  });
  it("missing job is unknown, never operational", () => {
    expect(serviceStatus([], now).every((x) => x.health === "unknown")).toBe(true);
  });
  it("stale heartbeat flagged", () => {
    expect(heartbeat("2026-12-16T10:50:00Z", now).ok).toBe(false);
    expect(heartbeat(null, now).ok).toBe(false);
  });
  it("entries enabled but research failing is named", () => {
    const s = serviceStatus([{ name: "research", last_attempt: "2026-12-16T15:00:00Z", last_success: null, last_error: "401" }], new Date("2026-12-16T15:01:00Z"));
    expect(entryState({ entries_enabled: true, stop_reason: null }, s)).toBe("Entries enabled · Research unavailable");
  });
  it("market phases across IST rollover", () => {
    expect(marketPhase(new Date("2026-12-16T13:00:00Z")).phase).toBe("preopen"); // 18:30 IST
    expect(marketPhase(new Date("2026-12-16T20:30:00Z")).phase).toBe("open"); // 02:00 IST next day
    expect(marketPhase(new Date("2026-12-18T22:00:00Z")).phase).toBe("ended");
  });
});
