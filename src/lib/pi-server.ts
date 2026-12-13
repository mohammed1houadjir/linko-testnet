// عميل خادمي لواجهة Pi Platform API الرسمية

import type { PiPaymentDto } from "./payment-logic";

const PI_API_BASE = "https://api.minepi.com/v2";

export interface PiMeDto {
  uid: string;
  username?: string;
}

// خطأ واجهة Pi مع رمز حالة HTTP دون تسريب مفاتيح أو أجسام حساسة
export class PiApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type FetchFn = typeof fetch;

// طلب JSON عام إلى Pi مع مهلة زمنية ومعالجة أخطاء موحدة
async function piRequest<T>(
  path: string,
  init: RequestInit,
  fetchFn: FetchFn,
): Promise<T> {
  let response: Response;
  try {
    response = await fetchFn(`${PI_API_BASE}${path}`, {
      ...init,
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
  } catch {
    throw new PiApiError(502, "pi_api_unreachable");
  }
  if (!response.ok) {
    throw new PiApiError(response.status, "pi_api_error");
  }
  return (await response.json()) as T;
}

// التحقق من رمز وصول المستخدم عبر نقطة /me الرسمية
export async function fetchPiMe(
  accessToken: string,
  fetchFn: FetchFn = fetch,
): Promise<PiMeDto> {
  const me = await piRequest<PiMeDto>(
    "/me",
    { headers: { Authorization: `Bearer ${accessToken}` } },
    fetchFn,
  );
  if (!me || typeof me.uid !== "string" || me.uid.length === 0) {
    throw new PiApiError(401, "invalid_pi_user");
  }
  return me;
}

// ترويسات مفتاح الخادم لعمليات الدفع
function serverHeaders(apiKey: string): Record<string, string> {
  return {
    Authorization: `Key ${apiKey}`,
    "Content-Type": "application/json",
  };
}

// جلب دفع من Platform API بمفتاح الخادم
export async function fetchPiPayment(
  apiKey: string,
  paymentId: string,
  fetchFn: FetchFn = fetch,
): Promise<PiPaymentDto> {
  return piRequest<PiPaymentDto>(
    `/payments/${encodeURIComponent(paymentId)}`,
    { headers: serverHeaders(apiKey) },
    fetchFn,
  );
}

// موافقة الخادم على دفع U2A
export async function approvePiPayment(
  apiKey: string,
  paymentId: string,
  fetchFn: FetchFn = fetch,
): Promise<PiPaymentDto> {
  return piRequest<PiPaymentDto>(
    `/payments/${encodeURIComponent(paymentId)}/approve`,
    { method: "POST", headers: serverHeaders(apiKey), body: "{}" },
    fetchFn,
  );
}

// إكمال دفع U2A بمعرف المعاملة
export async function completePiPayment(
  apiKey: string,
  paymentId: string,
  txid: string,
  fetchFn: FetchFn = fetch,
): Promise<PiPaymentDto> {
  return piRequest<PiPaymentDto>(
    `/payments/${encodeURIComponent(paymentId)}/complete`,
    {
      method: "POST",
      headers: serverHeaders(apiKey),
      body: JSON.stringify({ txid }),
    },
    fetchFn,
  );
}

// إلغاء دفع لم يكتمل
export async function cancelPiPayment(
  apiKey: string,
  paymentId: string,
  fetchFn: FetchFn = fetch,
): Promise<PiPaymentDto> {
  return piRequest<PiPaymentDto>(
    `/payments/${encodeURIComponent(paymentId)}/cancel`,
    { method: "POST", headers: serverHeaders(apiKey), body: "{}" },
    fetchFn,
  );
}

// جلب دفعات A2U غير المكتملة رسميًا لتسويتها عند الإقلاع وكل cron
export async function fetchIncompleteServerPayments(
  apiKey: string,
  fetchFn: FetchFn = fetch,
): Promise<PiPaymentDto[]> {
  const data = await piRequest<{ incomplete_server_payments?: PiPaymentDto[] }>(
    "/payments/incomplete_server_payments",
    { headers: serverHeaders(apiKey) },
    fetchFn,
  );
  return Array.isArray(data.incomplete_server_payments)
    ? data.incomplete_server_payments
    : [];
}
