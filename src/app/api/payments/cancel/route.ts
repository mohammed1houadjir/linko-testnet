// إلغاء دفع U2A لم يكتمل بعد التحقق منه

import { NextResponse } from "next/server";
import { getServerConfig } from "@/lib/config";
import { getPool } from "@/lib/db";
import {
  enforceRateLimit,
  errorResponse,
  readJsonBody,
  requireConfigured,
} from "@/lib/http";
import {
  authenticateRequest,
  loadVerifiedAnyPayment,
  persistPayment,
  piErrorMessage,
  piErrorStatus,
} from "@/lib/payment-service";
import { cancelPiPayment } from "@/lib/pi-server";
import { isValidPaymentId } from "@/lib/validation";

export const dynamic = "force-dynamic";

// الإلغاء بشكل آمن عند التكرار ورفض إلغاء دفع مكتمل
export async function POST(request: Request) {
  const limited = enforceRateLimit(request, "payment-cancel", 20);
  if (limited) return limited;
  const notConfigured = requireConfigured();
  if (notConfigured) return notConfigured;
  const body = await readJsonBody(request);
  if (!body || !isValidPaymentId(body.paymentId)) {
    return errorResponse(400, "invalid_payment_id");
  }
  const db = getPool();
  const apiKey = getServerConfig().piApiKey;
  if (!db || !apiKey) return errorResponse(503, "server_not_configured");
  try {
    const user = await authenticateRequest(request, db);
    let { payment, purpose } = await loadVerifiedAnyPayment(db, body.paymentId, user.uid);
    if (payment.status?.developer_completed) {
      const status = await persistPayment(db, payment, "cancel_rejected_completed", purpose);
      return errorResponse(409, "payment_already_completed", { status });
    }
    if (!payment.status?.cancelled && !payment.status?.user_cancelled) {
      await cancelPiPayment(apiKey, body.paymentId);
      ({ payment, purpose } = await loadVerifiedAnyPayment(db, body.paymentId, user.uid));
    }
    const status = await persistPayment(db, payment, "cancelled", purpose);
    return NextResponse.json({ ok: true, paymentId: payment.identifier, status });
  } catch (error) {
    return errorResponse(piErrorStatus(error), piErrorMessage(error));
  }
}
