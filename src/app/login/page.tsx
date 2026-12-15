import { redirect } from "next/navigation";
import { createSession, home, type User } from "@/lib/auth";
import { one } from "@/lib/db";

// Open access for assessors (owner decision, 15 Dec 2026): no password. Each button still
// creates a server-side session for one fixed role, so every view stays scoped on the server.
const VIEWS = [
  { username: "karthik", label: "Karthik", sub: "Investment desk: every trade, its reason, daily cost" },
  { username: "anand", label: "Mr Anand", sub: "Portfolio summary" },
  { username: "family07", label: "Family 07", sub: "One client family's share" },
] as const;

async function enter(form: FormData) {
  "use server";
  const username = String(form.get("view"));
  if (!VIEWS.some((v) => v.username === username)) redirect("/login");
  const u = await one(`select id, username, role, family_id from users where username=$1`, [username]);
  if (!u) redirect("/login?error=1");
  const user: User = { id: Number(u.id), username: u.username, role: u.role, familyId: u.family_id };
  await createSession(user);
  redirect(home(user.role));
}

export default async function Login({ searchParams }: PageProps<"/login">) {
  const sp = await searchParams;
  return (
    <main id="main" className="wrap" style={{ maxWidth: 560, paddingTop: 72 }}>
      <div className="eyebrow">Anchorline Capital · news-driven pilot</div>
      <h1>Choose a view</h1>
      <p className="lede">Paper trading with simulated money at real US prices. No sign-in needed. Each view shows only what that person would see.</p>
      {sp.error && <p role="alert" className="banner">That view is not set up yet.</p>}
      <form action={enter} className="grid" style={{ gap: 12, marginTop: 20 }}>
        {VIEWS.map((v) => (
          <button key={v.username} name="view" value={v.username} className="btn ghost" style={{ justifyContent: "space-between", minHeight: 64, textAlign: "left" }}>
            <span><strong>{v.label}</strong><br /><span className="small muted" style={{ fontWeight: 400 }}>{v.sub}</span></span><span aria-hidden="true">→</span>
          </button>
        ))}
      </form>
    </main>
  );
}
