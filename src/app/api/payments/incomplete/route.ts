// معالجة دفع ناقص يصل أثناء المصادقة قبل توفر رمز الوصول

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
  loadVerifiedAnyPayment,
  persistPayment,
  piErrorMessage,
  piErrorStatus,
} from "@/lib/payment-service";
import { cancelPiPayment, completePiPayment } from "@/lib/pi-server";
import { activateRental } from "@/lib/rental-service";
import { isValidPaymentId, isValidTxid } from "@/lib/validation";

export const dynamic = "force-dynamic";

// إكمال الدفع الناقص إن وُجدت معاملته أو إلغاؤه إن لم توجد، بعد التحقق من Platform API
export async function POST(request: Request) {
  const limited = enforceRateLimit(request, "payment-incomplete", 20);
  if (limited) return limited;
  const notConfigured = requireConfigured();
  if (notConfigured) return notConfigured;
  const body = await readJsonBody(request);
  if (!body || !isValidPaymentId(body.paymentId)) {
    return errorResponse(400, "invalid_payment_id");
  }
  if (body.txid !== undefined && body.txid !== null && !isValidTxid(body.txid)) {
    return errorResponse(400, "invalid_txid");
  }
  const db = getPool();
  const apiKey = getServerConfig().piApiKey;
  if (!db || !apiKey) return errorResponse(503, "server_not_configured");
  try {
    // لا رمز وصول بعد في هذه المرحلة، فيُتحقق من الدفع نفسه عبر Platform API
    let { payment, purpose, jobId, rentalId } = await loadVerifiedAnyPayment(db, body.paymentId);
    if (payment.status?.developer_completed) {
      const status = await persistPayment(db, payment, "incomplete_already_completed", purpose);
      return NextResponse.json({ ok: true, paymentId: payment.identifier, status });
    }
    if (payment.status?.cancelled || payment.status?.user_cancelled) {
      const status = await persistPayment(db, payment, "incomplete_cancelled", purpose);
      return NextResponse.json({ ok: true, paymentId: payment.identifier, status });
    }
    const txid = payment.transaction?.txid ?? (body.txid as string | undefined);
    if (txid && payment.transaction?.txid && payment.transaction.txid !== txid) {
      return errorResponse(422, "txid_mismatch");
    }
    if (txid) {
      await completePiPayment(apiKey, body.paymentId, txid);
      ({ payment, purpose, jobId, rentalId } = await loadVerifiedAnyPayment(db, body.paymentId));
      const status = await persistPayment(db, payment, "incomplete_completed", purpose);
      if (jobId) {
        await db.query(
          `update jobs set status = 'running', payment_id = $2, updated_at = now()
           where id = $1 and status = 'pending_payment'`,
          [jobId, body.paymentId],
        );
      }
      if (rentalId) {
        await activateRental(db, rentalId, body.paymentId);
      }
      return NextResponse.json({ ok: true, paymentId: payment.identifier, status, txid });
    }
    await cancelPiPayment(apiKey, body.paymentId);
    ({ payment, purpose, jobId, rentalId } = await loadVerifiedAnyPayment(db, body.paymentId));
    const status = await persistPayment(db, payment, "incomplete_cancelled_by_server", purpose);
    return NextResponse.json({ ok: true, paymentId: payment.identifier, status });
  } catch (error) {
    return errorResponse(piErrorStatus(error), piErrorMessage(error));
  }
}
