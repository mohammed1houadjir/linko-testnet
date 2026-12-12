// ملف مفتاح التحقق لبوابة مطوري Pi من جذر النطاق

import { getServerConfig } from "@/lib/config";

export const dynamic = "force-dynamic";

// إرجاع مفتاح التحقق نصيًا أو 404 إن لم يُضبط
export async function GET() {
  const key = getServerConfig().piValidationKey;
  if (!key) {
    return new Response("not configured", {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  return new Response(key, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
