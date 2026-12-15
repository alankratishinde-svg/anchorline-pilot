import { redirect } from "next/navigation";
import { currentUser, home } from "@/lib/auth";

export default async function Root() {
  const u = await currentUser().catch(() => null);
  redirect(u ? home(u.role) : "/login");
}
