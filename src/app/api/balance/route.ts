// الرصيد المدفوع مسبقًا الموحد: ملخص الرئيسية الحقيقي وحدود الشحن الخادمية

import { NextResponse } from "next/server";
import { balanceSummary } from "@/lib/balance-service";
import { getServerConfig, TOPUP_PURPOSE } from "@/lib/config";
import { getPool } from "@/lib/db";
import { enforceRateLimit, errorResponse, requireConfigured } from "@/lib/http";
import {
  authenticateRequest,
  piErrorMessage,
  piErrorStatus,
} from "@/lib/payment-service";

export const dynamic = "force-dynamic";

// رصيد المستخدم وسجل حركاته وإنفاق اليوم والخدمات الجارية، كلها من القاعدة
export async function GET(request: Request) {
  const limited = enforceRateLimit(request, "balance", 120);
  if (limited) return limited;
  const notConfigured = requireConfigured();
  if (notConfigured) return notConfigured;
  const db = getPool();
  if (!db) return errorResponse(503, "server_not_configured");
  try {
    const user = await authenticateRequest(request, db);
    const config = getServerConfig();
    const summary = await balanceSummary(db, user.uid);
    return NextResponse.json({
      ok: true,
      ...summary,
      topupPurpose: TOPUP_PURPOSE,
      topupMin: config.topupMin,
      topupMax: config.topupMax,
    });
  } catch (error) {
    return errorResponse(piErrorStatus(error), piErrorMessage(error));
  }
}
