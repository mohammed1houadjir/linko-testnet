// سجل أحداث تجاوز الفشل العام لكل الخدمات، بيانات حقيقية فقط

import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { listFailoverEvents } from "@/lib/failover-log";
import { enforceRateLimit, errorResponse } from "@/lib/http";
import { settleAllFailover } from "@/lib/p6-service";

export const dynamic = "force-dynamic";

// آخر أحداث الإصلاح الفعلية؛ قبل ترحيل P6 قائمة فارغة صادقة
export async function GET(request: Request) {
  const limited = enforceRateLimit(request, "failover", 120);
  if (limited) return limited;
  const db = getPool();
  if (!db) return errorResponse(503, "server_not_configured");
  try {
    await settleAllFailover(db).catch(() => undefined);
    return NextResponse.json({ ok: true, events: await listFailoverEvents(db) });
  } catch {
    return errorResponse(500, "failover_failed");
  }
}
