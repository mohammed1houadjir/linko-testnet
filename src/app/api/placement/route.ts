// سجل توظيف الخوادم العام بانهيار الدرجة، بيانات حقيقية فقط

import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { enforceRateLimit, errorResponse } from "@/lib/http";
import { p3Ready, placementLog } from "@/lib/p3-service";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const limited = enforceRateLimit(request, "placement", 120);
  if (limited) return limited;
  const db = getPool();
  if (!db) return errorResponse(503, "server_not_configured");
  try {
    if (!(await p3Ready(db))) return errorResponse(503, "p3_migration_required");
    return NextResponse.json({ ok: true, log: await placementLog(db) });
  } catch {
    return errorResponse(500, "placement_failed");
  }
}
