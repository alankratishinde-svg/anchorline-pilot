import "server-only";
import { createHmac, scryptSync, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { need } from "./config";
import { one, q } from "./db";

export type Role = "reviewer" | "owner" | "family";
export type User = { id: number; username: string; role: Role; familyId: number | null };

export function hashPassword(pw: string): string {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("hex")}$${scryptSync(pw, salt, 32).toString("hex")}`;
}
export function checkPassword(pw: string, stored: string): boolean {
  const [, salt, hash] = stored.split("$");
  const h = scryptSync(pw, Buffer.from(salt, "hex"), 32);
  return timingSafeEqual(h, Buffer.from(hash, "hex"));
}

const sign = (v: string) => createHmac("sha256", need("SESSION_SECRET")).update(v).digest("base64url");
const COOKIE = "ac_session";

export async function createSession(u: User) {
  const payload = Buffer.from(JSON.stringify({ id: u.id, exp: Date.now() + 12 * 3600_000 })).toString("base64url");
  (await cookies()).set(COOKIE, `${payload}.${sign(payload)}`, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 12 * 3600 });
}
export async function destroySession() { (await cookies()).delete(COOKIE); }

export async function currentUser(): Promise<User | null> {
  const raw = (await cookies()).get(COOKIE)?.value;
  if (!raw) return null;
  const [payload, sig] = raw.split(".");
  if (!payload || !sig) return null;
  const expected = sign(payload);
  if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  const { id, exp } = JSON.parse(Buffer.from(payload, "base64url").toString());
  if (Date.now() > exp) return null;
  const u = await one(`select id, username, role, family_id from users where id=$1`, [id]);
  return u ? { id: Number(u.id), username: u.username, role: u.role, familyId: u.family_id } : null;
}

/** Server-side gate for every scoped page and endpoint. */
export async function requireRole(...roles: Role[]): Promise<User> {
  const u = await currentUser();
  if (!u) redirect("/login");
  if (!roles.includes(u.role)) redirect(home(u.role));
  const path = (await headers()).get("x-pathname") ?? "";
  await q(`insert into access_log(user_id,path) values($1,$2)`, [u.id, path.slice(0, 200)]).catch(() => {});
  return u;
}

export function home(role: Role) {
  return role === "reviewer" ? "/review" : role === "owner" ? "/owner" : "/family";
}

export async function login(username: string, password: string): Promise<User | null> {
  const recent = await one(`select count(*)::int n from login_attempts where username=$1 and not ok and at > now() - interval '15 minutes'`, [username]);
  if ((recent?.n ?? 0) >= 5) return null;
  const u = await one(`select id, username, role, family_id, password_hash from users where username=$1`, [username]);
  const ok = Boolean(u && checkPassword(password, u.password_hash));
  await q(`insert into login_attempts(username,ok) values($1,$2)`, [username.slice(0, 60), ok]);
  return ok && u ? { id: Number(u.id), username: u.username, role: u.role, familyId: u.family_id } : null;
}

export function bearerOk(req: Request, secretName: string): boolean {
  const h = req.headers.get("authorization") ?? "";
  const want = `Bearer ${need(secretName)}`;
  return h.length === want.length && timingSafeEqual(Buffer.from(h), Buffer.from(want));
}
