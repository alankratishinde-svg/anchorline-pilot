import type { Session } from "@/lib/calendar";
// Real-shaped December 2026 sessions (Alpaca calendar format). Fixture only.
export const DEC: Session[] = ["2026-12-11","2026-12-14","2026-12-15","2026-12-16","2026-12-17","2026-12-18","2026-12-21"]
  .map((date) => ({ date, open: "09:30", close: "16:00" }));
