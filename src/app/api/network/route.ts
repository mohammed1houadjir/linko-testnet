// لوحة شبكة بأرقام حقيقية من قاعدة البيانات فقط

import { NextResponse } from "next/server";
import { networkStats } from "@/lib/compute-service";
import { settleAllFailover } from "@/lib/p6-service";
import { settleP7 } from "@/lib/p7-service";
import { getPool } from "@/lib/db";
import { enforceRateLimit, errorResponse } from "@/lib/http";

export const dynamic = "force-dynamic";

// إحصاءات مجمعة عامة دون أي بيانات شخصية
export async function GET(request: Request) {
  const limited = enforceRateLimit(request, "network", 120);
  if (limited) return limited;
  const db = getPool();
  if (!db) return errorResponse(503, "server_not_configured");
  try {
    // تسوية تجاوز فشل كل الخدمات أوتوماتيكيًا عند كل قراءة لوحة
    await settleAllFailover(db).catch(() => undefined);
    await settleP7(db).catch(() => undefined);
    return NextResponse.json({ ok: true, stats: await networkStats(db) });
  } catch {
    // قبل تشغيل ترحيل المرحلة الثانية تبقى اللوحة صادقة برسالة عدم الجاهزية
    return errorResponse(503, "phase2_migration_required");
  }
}
