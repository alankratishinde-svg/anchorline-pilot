import { q } from "@/lib/db";
import { appEnv } from "@/lib/config";


// Public liveness: freshness only, no numbers, ids or errors.
export async function GET() {
  try {
    const jobs = await q(`select name, last_success from job_state where env=$1`, [appEnv()]);
    const hb = await q(`select max(started_at) t from runs where env=$1`, [appEnv()]);
    return Response.json({ env: appEnv(), lastTick: hb[0]?.t ?? null, jobs: Object.fromEntries(jobs.map((j) => [j.name, j.last_success])) });
  } catch {
    return Response.json({ env: appEnv(), db: "unavailable" }, { status: 503 });
  }
}
