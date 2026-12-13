// منطق نقي للرصيد المدفوع مسبقًا الموحد: حدود الشحن والتحقق من دفعته

import { TOPUP_PURPOSE } from "./config";
import type { PaymentVerification, PiPaymentDto } from "./payment-logic";

// مبلغ Pi صالح: موجب وبسبع خانات عشرية كحد أقصى
export function isValidPiAmount(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value > 0 &&
    Math.abs(value * 10_000_000 - Math.round(value * 10_000_000)) <= 1e-6
  );
}

// التحقق من مبلغ شحن اختاره المستخدم ضمن حدود الخادم
export function parseTopupAmount(
  value: unknown,
  limits: { min: number; max: number },
): number | null {
  if (!isValidPiAmount(value)) return null;
  if (value < limits.min || value > limits.max) return null;
  return value;
}

// التحقق الكامل من دفع شحن U2A قادم من Platform API قبل قيده في الرصيد:
// المبلغ الفعلي المدفوع هو ما يُقيد، بعد فرض حدود الخادم والغرض والمستخدم
export function verifyTopupPayment(
  payment: PiPaymentDto,
  expected: {
    paymentId: string;
    userUid?: string;
    min: number;
    max: number;
  },
): PaymentVerification {
  if (payment.identifier !== expected.paymentId) {
    return { ok: false, reason: "payment_id_mismatch" };
  }
  if (parseTopupAmount(payment.amount, expected) === null) {
    return { ok: false, reason: "topup_amount_out_of_limits" };
  }
  if (expected.userUid && payment.user_uid !== expected.userUid) {
    return { ok: false, reason: "user_mismatch" };
  }
  if (payment.direction && payment.direction !== "user_to_app") {
    return { ok: false, reason: "direction_mismatch" };
  }
  if (payment.metadata?.purpose !== TOPUP_PURPOSE) {
    return { ok: false, reason: "purpose_mismatch" };
  }
  if (payment.status?.cancelled || payment.status?.user_cancelled) {
    return { ok: false, reason: "payment_cancelled" };
  }
  return { ok: true };
}
