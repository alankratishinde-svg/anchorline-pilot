// Alpaca PAPER adapter. The trading origin is a constant; there is no override.
import "server-only";
import { ALPACA_TRADING_ORIGIN, ALPACA_DATA_ORIGIN, need, externalWritesAllowed } from "./config";

export class BrokerError extends Error {
  constructor(public kind: "transient" | "auth" | "rejected" | "unknown", msg: string, public status?: number) { super(msg); }
}

function headers() {
  return {
    "APCA-API-KEY-ID": need("ALPACA_API_KEY_ID"),
    "APCA-API-SECRET-KEY": need("ALPACA_API_SECRET_KEY"),
    "content-type": "application/json",
  };
}

async function call<T>(origin: string, path: string, init: RequestInit = {}, timeoutMs = 6000): Promise<T> {
  const url = new URL(path, origin);
  if (url.origin !== origin) throw new BrokerError("rejected", "origin mismatch");
  let res: Response;
  try {
    res = await fetch(url, { ...init, headers: headers(), redirect: "error", signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
  } catch (e) {
    // Timeout/network: outcome UNKNOWN for writes. Never infer failure.
    throw new BrokerError("unknown", `network: ${(e as Error).name}`);
  }
  if (res.status === 401 || res.status === 403) throw new BrokerError("auth", `auth ${res.status}`, res.status);
  if (res.status === 429 || res.status >= 500) throw new BrokerError("transient", `http ${res.status}`, res.status);
  if (res.status === 404) throw new BrokerError("rejected", "not found", 404);
  if (!res.ok) throw new BrokerError("rejected", `http ${res.status}: ${(await res.text()).slice(0, 200)}`, res.status);
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

const trade = <T>(p: string, i?: RequestInit) => call<T>(ALPACA_TRADING_ORIGIN, p, i);
const data = <T>(p: string) => call<T>(ALPACA_DATA_ORIGIN, p);

export type Account = { account_number: string; status: string; equity: string; cash: string; last_equity: string; long_market_value: string; trading_blocked: boolean; account_blocked: boolean; currency: string; created_at: string; multiplier: string };
export type Position = { symbol: string; qty: string; avg_entry_price: string; market_value: string; current_price: string; side: string; qty_available: string };
export type Order = { id: string; client_order_id: string; symbol: string; side: "buy" | "sell"; qty: string; filled_qty: string; filled_avg_price: string | null; status: string; type: string; limit_price: string | null; submitted_at: string; updated_at: string; created_at: string };
export type FillActivity = { id: string; activity_type: string; transaction_time: string; type: string; price: string; qty: string; side: string; symbol: string; order_id: string; leaves_qty: string; cum_qty: string };
export type CalendarDay = { date: string; open: string; close: string };
export type Asset = { symbol: string; tradable: boolean; status: string; class: string; exchange: string; name: string };

export const broker = {
  account: () => trade<Account>("/v2/account"),
  clock: () => trade<{ timestamp: string; is_open: boolean; next_open: string; next_close: string }>("/v2/clock"),
  calendar: (start: string, end: string) => trade<CalendarDay[]>(`/v2/calendar?start=${start}&end=${end}`),
  positions: () => trade<Position[]>("/v2/positions"),
  asset: (s: string) => trade<Asset>(`/v2/assets/${encodeURIComponent(s)}`),
  orders: (after: string) => trade<Order[]>(`/v2/orders?status=all&limit=500&direction=asc&nested=false&after=${encodeURIComponent(after)}`),
  openOrders: () => trade<Order[]>("/v2/orders?status=open&limit=500&nested=false"),
  orderByClientId: (cid: string) => trade<Order>(`/v2/orders:by_client_order_id?client_order_id=${encodeURIComponent(cid)}`),
  fills: (after: string, pageToken?: string) =>
    trade<FillActivity[]>(`/v2/account/activities/FILL?direction=asc&page_size=100&after=${encodeURIComponent(after)}${pageToken ? `&page_token=${pageToken}` : ""}`),
  submit(o: { symbol: string; qty: number; side: "buy" | "sell"; type: "limit" | "market"; limit_price?: string; client_order_id: string }) {
    if (!externalWritesAllowed()) throw new BrokerError("rejected", "external writes disabled in this environment");
    return trade<Order>("/v2/orders", { method: "POST", body: JSON.stringify({ ...o, qty: String(o.qty), time_in_force: "day" }) });
  },
  cancel(id: string) {
    if (!externalWritesAllowed()) throw new BrokerError("rejected", "external writes disabled in this environment");
    return trade<void>(`/v2/orders/${encodeURIComponent(id)}`, { method: "DELETE" });
  },
  latestQuote: (s: string) => data<{ quote: { ap: number; bp: number; t: string } }>(`/v2/stocks/${encodeURIComponent(s)}/quotes/latest?feed=iex`),
  latestTrade: (s: string) => data<{ trade: { p: number; t: string } }>(`/v2/stocks/${encodeURIComponent(s)}/trades/latest?feed=iex`),
  news: (start: string, pageToken?: string, end?: string) =>
    // Newest first: fresh stories matter most; older unread ranges are reported as gaps.
    data<{ news: NewsItem[]; next_page_token: string | null }>(`/v1beta1/news?start=${encodeURIComponent(start)}${end ? `&end=${encodeURIComponent(end)}` : ""}&limit=50&sort=desc&include_content=false${pageToken ? `&page_token=${pageToken}` : ""}`),
};

export type NewsItem = { id: number; headline: string; author: string; created_at: string; updated_at: string; summary: string; url: string; symbols: string[]; source: string };

/** Terminal order statuses per Alpaca docs. */
export const TERMINAL = new Set(["filled", "canceled", "expired", "rejected", "replaced", "done_for_day"]);
