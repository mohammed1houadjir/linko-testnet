// خدمة مشتركة لمصادقة الطلبات والتحقق من الدفعات وتسجيلها

import type { Pool } from "pg";
import { getServerConfig, PHASE1_PURPOSE } from "./config";
import { recordPayment, recordPaymentEvent, upsertUser } from "./db";
import {
  verifyPhase1Payment,
  type PiPaymentDto,
} from "./payment-logic";
import { fetchPiMe, fetchPiPayment, PiApiError } from "./pi-server";
import { parseBearerToken } from "./validation";

export interface AuthenticatedUser {
  uid: string;
  username: string | null;
}

// مصادقة طلب عبر رمز Pi والتحقق منه خادميًا ثم حفظ المستخدم
export async function authenticateRequest(
  request: Request,
  db: Pool,
): Promise<AuthenticatedUser> {
  const token = parseBearerToken(request.headers.get("authorization"));
  if (!token) throw new PiApiError(401, "missing_access_token");
  const me = await fetchPiMe(token);
  const user = { uid: me.uid, username: me.username ?? null };
  await upsertUser(db, user.uid, user.username);
  return user;
}

// جلب دفع والتحقق منه مقابل مبلغ المرحلة وغرضها والمستخدم عند توفره
export async function loadVerifiedPayment(
  paymentId: string,
  userUid?: string,
): Promise<PiPaymentDto> {
  const config = getServerConfig();
  if (!config.piApiKey || config.phase1Amount === null) {
    throw new PiApiError(503, "server_not_configured");
  }
  const payment = await fetchPiPayment(config.piApiKey, paymentId);
  const verification = verifyPhase1Payment(payment, {
    paymentId,
    amount: config.phase1Amount,
    userUid,
  });
  if (!verification.ok) {
    // الدفع الملغي حالة مشروعة تُعاد للعميل كما هي دون تنفيذ إضافي
    if (verification.reason === "payment_cancelled") return payment;
    throw new PiApiError(422, verification.reason);
  }
  return payment;
}

// حفظ الدفع وحدثه في قاعدة البيانات وإرجاع حالته المحلية
export async function persistPayment(
  db: Pool,
  payment: PiPaymentDto,
  eventType: string,
): Promise<string> {
  await upsertUser(db, payment.user_uid, null);
  const status = await recordPayment(db, payment, PHASE1_PURPOSE);
  await recordPaymentEvent(db, payment.identifier, eventType, {
    status,
    txid: payment.transaction?.txid ?? null,
  });
  return status;
}

// تحويل أخطاء Pi إلى رمز حالة مناسب دون تسريب تفاصيل
export function piErrorStatus(error: unknown): number {
  if (error instanceof PiApiError) {
    if (error.status === 401 || error.status === 403) return 401;
    if (error.status === 404) return 404;
    if (error.status === 422 || error.status === 503) return error.status;
    return 502;
  }
  return 500;
}

// رسالة خطأ آمنة للعميل
export function piErrorMessage(error: unknown): string {
  if (error instanceof PiApiError) return error.message;
  return "internal_error";
}
