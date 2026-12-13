// قياس نطاق حقيقي للوكيل: تنزيل بايتات معلومة ورفعها للمنسق

import { NextResponse } from "next/server";
import { enforceRateLimit, errorResponse } from "@/lib/http";

export const dynamic = "force-dynamic";

const MAX_BYTES = 1_048_576;

// تنزيل حجم معلوم يقيسه الوكيل بزمنه الفعلي
export async function GET(request: Request) {
  const limited = enforceRateLimit(request, "bandwidth", 60);
  if (limited) return limited;
  const requested = Number(new URL(request.url).searchParams.get("bytes") ?? "262144");
  const bytes = Math.min(MAX_BYTES, Math.max(1024, Math.floor(requested) || 262144));
  return new NextResponse(new Uint8Array(bytes), {
    headers: { "content-type": "application/octet-stream", "cache-control": "no-store" },
  });
}

// استقبال رفع معلوم الحجم وعدّه فقط
export async function POST(request: Request) {
  const limited = enforceRateLimit(request, "bandwidth", 60);
  if (limited) return limited;
  const data = await request.arrayBuffer();
  if (data.byteLength > MAX_BYTES) return errorResponse(413, "too_large");
  return NextResponse.json({ ok: true, received: data.byteLength });
}
