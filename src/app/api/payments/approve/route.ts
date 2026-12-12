// موافقة الخادم على دفع U2A بعد التحقق الكامل منه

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
  loadVerifiedPayment,
  persistPayment,
  piErrorMessage,
  piErrorStatus,
} from "@/lib/payment-service";
import { approvePiPayment } from "@/lib/pi-server";
import { isValidPaymentId } from "@/lib/validation";

export const dynamic = "force-dynamic";

// الموافقة بشكل آمن عند التكرار على دفع المرحلة الأولى
export async function POST(request: Request) {
  const limited = enforceRateLimit(request, "payment-approve", 20);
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
    let payment = await loadVerifiedPayment(body.paymentId, user.uid);
    if (payment.status?.cancelled || payment.status?.user_cancelled) {
      const status = await persistPayment(db, payment, "approve_cancelled");
      return NextResponse.json({ ok: true, paymentId: payment.identifier, status });
    }
    if (!payment.status?.developer_approved && !payment.status?.developer_completed) {
      payment = await approvePiPayment(apiKey, body.paymentId);
      // إعادة التحقق من استجابة الموافقة قبل التسجيل
      payment = await loadVerifiedPayment(body.paymentId, user.uid);
    }
    const status = await persistPayment(db, payment, "approved");
    return NextResponse.json({ ok: true, paymentId: payment.identifier, status });
  } catch (error) {
    return errorResponse(piErrorStatus(error), piErrorMessage(error));
  }
}
