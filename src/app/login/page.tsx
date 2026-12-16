import { redirect } from "next/navigation";
import { createSession, home, type User } from "@/lib/auth";
import { one } from "@/lib/db";
import { Backdrop, Monogram } from "@/components/Backdrop";

// Open access for assessors (owner decision, 15 Dec 2026): no password. Each button still
// creates a server-side session for one fixed role, so every view stays scoped on the server.
const VIEWS = [
  { username: "karthik", label: "Karthik · Investment desk", sub: "Every trade, its evidence, risk checks and daily cost" },
  { username: "anand", label: "Mr Anand · Portfolio summary", sub: "What happened to the $100,000" },
  { username: "family07", label: "Family 07 · Your family's share", sub: "A private statement for one client family" },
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
    <>
      <Backdrop position="50% 10%" preload />
      <main id="main" className="login-page">
        <div className="login-panel">
          <Monogram size={34} />
          <div className="eyebrow" style={{ marginTop: 14 }}>Anchorline Capital · News-driven US equities pilot</div>
          <h1>Choose a view</h1>
          <p className="small" style={{ color: "var(--ink-2)" }}>Paper account: simulated money at real US prices, 14–18 December 2026. Not investment advice.</p>
          {sp.error && <p role="alert" className="banner">That view is not set up yet.</p>}
          <form action={enter} className="grid" style={{ gap: 10, marginTop: 16 }}>
            {VIEWS.map((v) => (
              <button key={v.username} name="view" value={v.username} className="choice">
                <span><strong>{v.label}</strong><small>{v.sub}</small></span><span aria-hidden="true">→</span>
              </button>
            ))}
          </form>
          <p className="small muted" style={{ marginTop: 14, marginBottom: 0 }}>Assessor preview: one click opens each role's server-scoped view. It does not sign in a real client family.</p>
        </div>
      </main>
    </>
  );
}
