// طلب صرف مستحقات العامل عبر A2U عند بلوغ الحد الأدنى

import { NextResponse } from "next/server";
import { requestPayout } from "@/lib/a2u";
import { getPool } from "@/lib/db";
import { enforceRateLimit, errorResponse, requireConfigured } from "@/lib/http";
import {
  authenticateRequest,
  piErrorMessage,
  piErrorStatus,
} from "@/lib/payment-service";

export const dynamic = "force-dynamic";

// صرف فعلي إن توفرت بذرة المحفظة، وإلا تبقى المستحقات pending بصدق
export async function POST(request: Request) {
  const limited = enforceRateLimit(request, "payout", 10);
  if (limited) return limited;
  const notConfigured = requireConfigured();
  if (notConfigured) return notConfigured;
  const db = getPool();
  if (!db) return errorResponse(503, "server_not_configured");
  try {
    const user = await authenticateRequest(request, db);
    const outcome = await requestPayout(db, user.uid);
    return NextResponse.json({ ok: true, payout: outcome });
  } catch (error) {
    return errorResponse(piErrorStatus(error), piErrorMessage(error));
  }
}
