// إعدادات عامة آمنة للعميل دون أي أسرار

import { NextResponse } from "next/server";
import {
  getServerConfig,
  missingRequiredConfig,
  PHASE1_PURPOSE,
  TOPUP_PURPOSE,
} from "@/lib/config";
import { errorResponse } from "@/lib/http";

export const dynamic = "force-dynamic";

// إرجاع مبلغ المرحلة ووضع sandbox وحالة اكتمال الإعداد
export async function GET() {
  const config = getServerConfig();
  if (config.phase1Amount === null) {
    return errorResponse(503, "invalid_phase1_amount");
  }
  return NextResponse.json({
    ok: true,
    appName: "linko",
    phase: 3,
    unifiedPhase: "P1",
    topupPurpose: TOPUP_PURPOSE,
    topupMin: config.topupMin,
    topupMax: config.topupMax,
    sandbox: config.sandbox,
    amount: config.phase1Amount,
    purpose: PHASE1_PURPOSE,
    configured: missingRequiredConfig(config).length === 0,
  });
}
