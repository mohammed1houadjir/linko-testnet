// تحقق صارم من مدخلات واجهات API قبل أي معالجة

const PAYMENT_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
const TXID_PATTERN = /^[A-Fa-f0-9]{16,128}$/;

// التحقق من معرف دفع Pi
export function isValidPaymentId(value: unknown): value is string {
  return typeof value === "string" && PAYMENT_ID_PATTERN.test(value);
}

// التحقق من معرف معاملة البلوكتشين
export function isValidTxid(value: unknown): value is string {
  return typeof value === "string" && TXID_PATTERN.test(value);
}

// التحقق من رمز وصول Pi دون قبول مسافات أو قيم فارغة
export function isValidAccessToken(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 10 &&
    value.length <= 4096 &&
    !/\s/.test(value)
  );
}

// استخراج رمز Bearer من ترويسة Authorization
export function parseBearerToken(header: string | null): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/.exec(header.trim());
  if (!match || !isValidAccessToken(match[1])) return null;
  return match[1];
}

// التأكد أن القيمة كائن JSON بسيط وليست مصفوفة أو قيمة أولية
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
