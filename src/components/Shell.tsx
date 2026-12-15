import Link from "next/link";
import type { User } from "@/lib/auth";
import { appEnv } from "@/lib/config";

const NAV: Record<User["role"], [string, string][]> = {
  reviewer: [["/review", "Status"], ["/review/ledger", "Decision ledger"], ["/review/policy", "Policy"], ["/review/cost", "Daily cost"]],
  owner: [["/owner", "Portfolio"]],
  family: [["/family", "Your family's share"]],
};

export function Shell({ user, path, children }: { user: User; path: string; children: React.ReactNode }) {
  const env = appEnv();
  return (
    <>
      <header className="top">
        <div className="wrap">
          <Link href={NAV[user.role][0][0]} className="brand">Anchorline Capital<small>News-driven pilot · Alpaca paper account</small></Link>
          <nav className="views" aria-label="Sections">
            {NAV[user.role].map(([href, label]) => (
              <Link key={href} href={href} aria-current={path === href ? "page" : undefined}>{label}</Link>
            ))}
            <form action="/logout" method="post" className="switch"><button className="linkbtn" type="submit">Switch view</button></form>
          </nav>
        </div>
      </header>
      <main id="main" className="wrap">
        {env !== "production" && <div className="banner" role="status"><strong>{env.toUpperCase()} environment.</strong> Not pilot data. No broker orders or real mail from here.</div>}
        {children}
      </main>
      <footer className="foot"><div className="wrap">Paper trading with simulated money at real US prices. A learning exercise, not investment advice. Times in US Eastern (ET) with India (IST).</div></footer>
    </>
  );
}
