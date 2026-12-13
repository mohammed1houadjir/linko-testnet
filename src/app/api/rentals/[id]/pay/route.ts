// موافقة وإكمال دفع U2A المحجوز لجلسة كراء ثم تفعيلها أوتوماتيكيًا

import { NextResponse } from "next/server";
import { getServerConfig, RENTAL_PURPOSE } from "@/lib/config";
import { getPool } from "@/lib/db";
import {
  enforceRateLimit,
  errorResponse,
  readJsonBody,
  requireConfigured,
} from "@/lib/http";
import {
  authenticateRequest,
  loadVerifiedRentalPayment,
  persistPayment,
  piErrorMessage,
  piErrorStatus,
} from "@/lib/payment-service";
import { approvePiPayment, completePiPayment } from "@/lib/pi-server";
import { activateRental, isPhase3Missing } from "@/lib/rental-service";
import { isValidPaymentId, isValidTxid } from "@/lib/validation";

export const dynamic = "force-dynamic";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// إجراء approve أو complete لدفع الكراء بعد تحقق كامل من Platform API
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const limited = enforceRateLimit(request, "rental-pay", 30);
  if (limited) return limited;
  const notConfigured = requireConfigured();
  if (notConfigured) return notConfigured;
  const { id: rentalId } = await context.params;
  if (!UUID_PATTERN.test(rentalId)) return errorResponse(400, "invalid_rental_id");
  const body = await readJsonBody(request);
  if (
    !body ||
    !isValidPaymentId(body.paymentId) ||
    (body.action !== "approve" && body.action !== "complete") ||
    (body.action === "complete" && !isValidTxid(body.txid))
  ) {
    return errorResponse(400, "invalid_rental_payment");
  }
  const db = getPool();
  const apiKey = getServerConfig().piApiKey;
  if (!db || !apiKey) return errorResponse(503, "server_not_configured");
  try {
    const user = await authenticateRequest(request, db);
    const rentalRow = await db.query<{ total_price: string; status: string }>(
      `select total_price, status from rental_sessions
       where id = $1 and requester_uid = $2`,
      [rentalId, user.uid],
    );
    if (rentalRow.rows.length === 0) return errorResponse(404, "rental_not_found");
    const expected = {
      rentalId,
      amount: Number(rentalRow.rows[0].total_price),
      userUid: user.uid,
    };
    let payment = await loadVerifiedRentalPayment(body.paymentId, expected);
    if (payment.status?.cancelled || payment.status?.user_cancelled) {
      const status = await persistPayment(db, payment, "rental_cancelled", RENTAL_PURPOSE);
      await db.query(
        `update rental_sessions set status = 'cancelled', updated_at = now()
         where id = $1 and status = 'pending_payment'`,
        [rentalId],
      );
      return NextResponse.json({ ok: true, status, rentalStatus: "cancelled" });
    }
    if (body.action === "approve") {
      if (!payment.status?.developer_approved && !payment.status?.developer_completed) {
        await approvePiPayment(apiKey, body.paymentId);
        payment = await loadVerifiedRentalPayment(body.paymentId, expected);
      }
      const status = await persistPayment(db, payment, "rental_approved", RENTAL_PURPOSE);
      return NextResponse.json({ ok: true, status });
    }
    const txid = body.txid as string;
    if (payment.transaction?.txid && payment.transaction.txid !== txid) {
      return errorResponse(422, "txid_mismatch");
    }
    if (!payment.status?.developer_completed) {
      await completePiPayment(apiKey, body.paymentId, txid);
      payment = await loadVerifiedRentalPayment(body.paymentId, expected);
    }
    const status = await persistPayment(db, payment, "rental_completed", RENTAL_PURPOSE);
    // الدفع الآن محجوز عند التطبيق؛ التفعيل فوري إن بقيت العقدة متاحة
    const rentalStatus = await activateRental(db, rentalId, body.paymentId);
    return NextResponse.json({ ok: true, status, rentalStatus });
  } catch (error) {
    if (isPhase3Missing(error)) {
      return errorResponse(503, "phase3_migration_required");
    }
    return errorResponse(piErrorStatus(error), piErrorMessage(error));
  }
}
