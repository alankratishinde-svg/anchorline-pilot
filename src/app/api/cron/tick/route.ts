import { bearerOk } from "@/lib/auth";
import { tick } from "@/lib/engine";

export const maxDuration = 60;

// cron-job.org: POST every minute with `Authorization: Bearer <CRON_SECRET>`.
export async function POST(req: Request) {
  if (!bearerOk(req, "CRON_SECRET")) return new Response("unauthorized", { status: 401 });
  const r = await tick(25000); // under cron-job.org's 30 s timeout
  // Minimal, non-sensitive response.
  return Response.json({ run: r.runId, ok: r.steps.filter((s) => s.ok).length, failed: r.steps.filter((s) => !s.ok).map((s) => s.step) });
}
