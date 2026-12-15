import { redirect } from "next/navigation";
import { login, createSession, home } from "@/lib/auth";

async function signIn(form: FormData) {
  "use server";
  const u = await login(String(form.get("username") ?? "").trim().toLowerCase(), String(form.get("password") ?? ""));
  if (!u) redirect("/login?error=1");
  await createSession(u);
  redirect(home(u.role));
}

export default async function Login({ searchParams }: PageProps<"/login">) {
  const sp = await searchParams;
  return (
    <main id="main" className="wrap" style={{ maxWidth: 460, paddingTop: 72 }}>
      <div className="eyebrow">Anchorline Capital</div>
      <h1>Pilot ledger</h1>
      <p className="lede">Sign in with the access you were given. Each sign-in sees only its own view.</p>
      {sp.error && <p role="alert" className="banner">Those details did not match, or too many attempts. Wait 15 minutes and try again.</p>}
      <form action={signIn} className="login grid" style={{ gap: 14, marginTop: 18 }}>
        <label className="grid" style={{ gap: 4 }}>Username<input name="username" autoComplete="username" required /></label>
        <label className="grid" style={{ gap: 4 }}>Password<input name="password" type="password" autoComplete="current-password" required /></label>
        <button className="btn" type="submit">Sign in</button>
      </form>
    </main>
  );
}
