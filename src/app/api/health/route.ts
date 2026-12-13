// فحص صحة صادق لحالة الإعداد وقاعدة البيانات

import { NextResponse } from "next/server";
import { getServerConfig, missingRequiredConfig } from "@/lib/config";
import { getPool } from "@/lib/db";

export const dynamic = "force-dynamic";

// إرجاع حالة الإعداد واتصال قاعدة البيانات دون كشف قيم الأسرار
export async function GET() {
  const config = getServerConfig();
  const missing = missingRequiredConfig(config);
  let database: "connected" | "not_configured" | "error" = "not_configured";
  const pool = getPool();
  if (pool) {
    try {
      await pool.query("select 1");
      database = "connected";
    } catch (error) {
      database = "error";
      // تسجيل رمز الخطأ فقط للتشخيص دون كشف أي قيم سرية
      const code =
        error && typeof error === "object" && "code" in error
          ? String((error as { code?: unknown }).code)
          : "unknown";
      console.error("health database check failed:", code);
    }
  }
  const ok = missing.length === 0 && database === "connected";
  return NextResponse.json(
    { ok, phase: 3, unifiedPhase: "P5", sandbox: config.sandbox, database, missing },
    { status: ok ? 200 : 503 },
  );
}
