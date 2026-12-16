// Display helpers. Full precision in, rounding only at display.
export const usd = (v: string | number | null | undefined, dash = "—") => {
  if (v === null || v === undefined || v === "") return dash;
  const n = Number(v);
  return `${n < 0 ? "−" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};
export const signedUsd = (v: string | number | null | undefined) => {
  if (v === null || v === undefined) return "—";
  const n = Number(v);
  return `${n > 0 ? "+" : n < 0 ? "−" : "±"}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};
export const pct = (v: number | null, d = 2) => (v === null || !Number.isFinite(v) ? "—" : `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(d)}%`);
export const shares = (v: string | number) => Number(v).toLocaleString("en-US", { maximumFractionDigits: 4 });

const f = (tz: string) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export const et = (d: Date | string | null | undefined) => (d ? `${f("America/New_York").format(new Date(d))} ET` : "—");
export const ist = (d: Date | string | null | undefined) => (d ? `${f("Asia/Kolkata").format(new Date(d))} IST` : "—");
export const both = (d: Date | string | null | undefined) => (d ? `${et(d)} · ${ist(d)}` : "—");
export const ago = (d: Date | string | null | undefined) => {
  if (!d) return "never";
  const m = Math.round((Date.now() - new Date(d).getTime()) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} h ${m % 60} min ago` : `${Math.floor(h / 24)} days ago`;
};

/** Plain-language reason for where a candidate stopped. */
export const STOP_TEXT: Record<string, string> = {
  INVALID_OUTPUT: "Analysis incomplete · Response format invalid",
  FABRICATED_EVIDENCE: "Quote not found in the source",
  FABRICATED_NUMBER: "Figure not found in the quoted evidence",
  TICKER_CONFLICT: "Listed company is not the one in the story",
  MODEL_SKIP: "No measurable company-specific change",
  NOT_POSITIVE: "Not positive for shareholders (long-only)",
  WEAK_SIGNAL: "Materiality, directness or timing scored zero",
  BELOW_THRESHOLD: "Score below the 0.65 entry bar",
  NO_TIME: "Not enough pilot sessions left",
  MODEL_FAILURE: "Analysis incomplete · Model setup error (unscored)",
  ACTIVE_CYCLE: "Already holding this stock",
  CONCENTRATION: "Would breach the per-stock limit",
  CASH_RESERVE: "Would breach the cash reserve",
  STALE_QUOTE: "Price quote too old",
  WIDE_SPREAD: "Bid-ask spread too wide",
  NO_QUOTE: "No live price",
  NOT_TRADABLE_COMMON_STOCK: "Not a tradable US common stock",
  ASSET_UNKNOWN: "Symbol not found at the broker",
  POLICY_PAUSE: "New purchases paused by instruction",
  POLICY_SYMBOL_BLOCK: "Stock blocked by instruction",
};
export const stopText = (code: string | null | undefined) => {
  if (!code) return "—";
  const k = code.split(":")[0];
  return STOP_TEXT[k] ?? code.replace(/_/g, " ").toLowerCase();
};
