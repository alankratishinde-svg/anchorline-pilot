import { describe, it, expect } from "vitest";
import { etToUtc, exitDeadline, inEntryWindow, fmt } from "@/lib/calendar";
import { DEC } from "./fixtures";
const P = DEC.filter((s) => s.date >= "2026-12-14" && s.date <= "2026-12-18");

describe("calendar", () => {
  it("09:30 ET = 20:00 IST in December", () => {
    const t = etToUtc("2026-12-15", "09:30");
    expect(t.toISOString()).toBe("2026-12-15T14:30:00.000Z");
    expect(fmt(t, "Asia/Kolkata")).toContain("20:00");
  });
  it("Mon fill -> Wed close; Thu fill -> Fri close (final)", () => {
    expect(exitDeadline(P, "2026-12-14", 3).toISOString()).toBe("2026-12-16T21:00:00.000Z");
    expect(exitDeadline(P, "2026-12-17", 3).toISOString()).toBe("2026-12-18T21:00:00.000Z");
  });
  it("stricter policy shortens deadline", () => {
    expect(exitDeadline(P, "2026-12-15", 1).toISOString()).toBe("2026-12-15T21:00:00.000Z");
  });
  it("holiday skipped: calendar without 16th counts real sessions", () => {
    const h = P.filter((s) => s.date !== "2026-12-16");
    expect(exitDeadline(h, "2026-12-15", 3).toISOString()).toBe("2026-12-18T21:00:00.000Z");
  });
  it("entry window: open+5 to close-90; final day before noon", () => {
    expect(inEntryWindow(P, etToUtc("2026-12-15", "09:34"), "2026-12-18", null).ok).toBe(false);
    expect(inEntryWindow(P, etToUtc("2026-12-15", "09:35"), "2026-12-18", null).ok).toBe(true);
    expect(inEntryWindow(P, etToUtc("2026-12-15", "14:30"), "2026-12-18", null).ok).toBe(false);
    expect(inEntryWindow(P, etToUtc("2026-12-18", "11:59"), "2026-12-18", null).ok).toBe(true);
    expect(inEntryWindow(P, etToUtc("2026-12-18", "12:00"), "2026-12-18", null).ok).toBe(false);
  });
  it("early close respected", () => {
    const e = P.map((s) => s.date === "2026-12-17" ? { ...s, close: "13:00" } : s);
    expect(inEntryWindow(e, etToUtc("2026-12-17", "11:31"), "2026-12-18", null).ok).toBe(false);
  });
});
