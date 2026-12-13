// نداء cron للتسوية: دفعات A2U غير المكتملة والصرف والسمعة وSLA وحقبة Merkle
import { NextResponse } from "next/server";
import { getServerConfig } from "@/lib/config";
import { getPool } from "@/lib/db";
import { errorResponse } from "@/lib/http";
import { settleAllFailover } from "@/lib/p6-service";
import { settleP7 } from "@/lib/p7-service";

export const dynamic = "force-dynamic";

// محمي بسر cron؛ بلا سر مضبوط يرفض بصدق ولا يعمل مفتوحًا
export async function GET(request: Request) {
  const secret = getServerConfig().cronSecret;
  if (!secret) return errorResponse(503, "cron_not_configured");
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return errorResponse(401, "unauthorized");
  }
  const db = getPool();
  if (!db) return errorResponse(503, "server_not_configured");
  await settleAllFailover(db).catch(() => undefined);
  return NextResponse.json({ ok: true, settlement: await settleP7(db, true) });
}
