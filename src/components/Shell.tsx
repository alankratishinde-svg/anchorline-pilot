import Link from "next/link";
import type { User } from "@/lib/auth";
import { appEnv } from "@/lib/config";
import { marketPhase } from "@/lib/views/status";
import { et, ist } from "@/lib/format";
import { Backdrop, Monogram } from "./Backdrop";

const NAV: Record<User["role"], [string, string][]> = {
  reviewer: [["/review", "Overview"], ["/review/intelligence", "Intelligence"], ["/review/ledger", "Decisions"], ["/review/learning", "Learning"], ["/review/policy", "Policy"], ["/review/reports", "Reports"], ["/review/cost", "Cost"], ["/review/system", "System"]],
  owner: [["/owner", "Portfolio"]],
  family: [["/family", "Your family's share"]],
};
const ROLE: Record<User["role"], string> = { reviewer: "Investment desk", owner: "Portfolio summary", family: "Family 07 · statement" };

export function Shell({ user, path, children }: { user: User; path: string; children: React.ReactNode }) {
  const env = appEnv();
  const now = new Date();
  const m = marketPhase(now);
  return (
    <>
      <Backdrop />
      <header className="mast">
        <div className="mast-in">
          <Link href={NAV[user.role][0][0]} className="plate brand">
            <Monogram />
            <span><b>Anchorline Capital</b><small>{ROLE[user.role]}</small></span>
          </Link>
          <div className="plate meta">
            <span className="phase"><span className={`dot ${m.phase === "open" ? "on" : ""}`} aria-hidden="true" />{m.label}</span>
            <span className="clock num">{et(now)} · {ist(now)}</span>
            <form action="/logout" method="post"><button className="linkbtn" type="submit">Switch view</button></form>
          </div>
        </div>
      </header>
      <div className="sheet">
        <nav className="views" aria-label="Sections">
          {NAV[user.role].map(([href, label]) => (
            <Link key={href} href={href} aria-current={path === href ? "page" : undefined}>{label}</Link>
          ))}
        </nav>
        <main id="main">
          {env !== "production" && <div className="banner" role="status"><strong>{env.toUpperCase()} environment · isolated copy of pilot data.</strong> No broker orders or real mail from here.</div>}
          {children}
        </main>
        <footer className="foot">Paper trading with simulated money at real US prices. A learning exercise, not investment advice. Times in US Eastern (ET) with India (IST).</footer>
      </div>
    </>
  );
}
