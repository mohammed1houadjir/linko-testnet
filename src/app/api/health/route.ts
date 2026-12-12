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
    } catch {
      database = "error";
    }
  }
  const ok = missing.length === 0 && database === "connected";
  return NextResponse.json(
    { ok, phase: 1, sandbox: config.sandbox, database, missing },
    { status: ok ? 200 : 503 },
  );
}
