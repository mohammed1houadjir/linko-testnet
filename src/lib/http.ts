// أدوات HTTP مشتركة لنقاط API

import { NextResponse } from "next/server";
import { getServerConfig, missingRequiredConfig } from "./config";
import { checkRateLimit, clientIp } from "./rate-limit";
import { isRecord } from "./validation";

const MAX_BODY_BYTES = 16_384;

// استجابة خطأ JSON موحدة دون تفاصيل داخلية
export function errorResponse(
  status: number,
  error: string,
  extra?: Record<string, unknown>,
): NextResponse {
  return NextResponse.json({ ok: false, error, ...extra }, { status });
}

// التحقق من اكتمال إعدادات الخادم قبل أي عملية حقيقية
export function requireConfigured(): NextResponse | null {
  const missing = missingRequiredConfig(getServerConfig());
  if (missing.length === 0) return null;
  return errorResponse(503, "server_not_configured", { missing });
}

// تطبيق حد معدل الطلبات على نقطة API
export function enforceRateLimit(
  request: Request,
  bucket: string,
  limit: number,
): NextResponse | null {
  const result = checkRateLimit(
    `${bucket}:${clientIp(request)}`,
    limit,
    60_000,
  );
  if (result.allowed) return null;
  const response = errorResponse(429, "rate_limited", {
    retryAfterSeconds: result.retryAfterSeconds,
  });
  response.headers.set("Retry-After", String(result.retryAfterSeconds));
  return response;
}

// قراءة جسم JSON بحجم محدود والتحقق أنه كائن
export async function readJsonBody(
  request: Request,
  maxBytes: number = MAX_BODY_BYTES,
): Promise<Record<string, unknown> | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  const text = await request.text();
  if (text.length > maxBytes) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
