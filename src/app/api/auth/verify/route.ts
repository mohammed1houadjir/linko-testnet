// التحقق الخادمي من مصادقة Pi وحفظ المستخدم

import { NextResponse } from "next/server";
import { getPool, upsertUser } from "@/lib/db";
import {
  enforceRateLimit,
  errorResponse,
  readJsonBody,
  requireConfigured,
} from "@/lib/http";
import { fetchPiMe, PiApiError } from "@/lib/pi-server";
import { isValidAccessToken } from "@/lib/validation";

export const dynamic = "force-dynamic";

// استقبال رمز الوصول والتحقق منه عبر /me قبل إرجاع هوية المستخدم
export async function POST(request: Request) {
  const limited = enforceRateLimit(request, "auth-verify", 20);
  if (limited) return limited;
  const notConfigured = requireConfigured();
  if (notConfigured) return notConfigured;
  const body = await readJsonBody(request);
  if (!body || !isValidAccessToken(body.accessToken)) {
    return errorResponse(400, "invalid_access_token");
  }
  const db = getPool();
  if (!db) return errorResponse(503, "server_not_configured");
  try {
    const me = await fetchPiMe(body.accessToken);
    await upsertUser(db, me.uid, me.username ?? null);
    return NextResponse.json({
      ok: true,
      user: { uid: me.uid, username: me.username ?? null },
    });
  } catch (error) {
    if (error instanceof PiApiError && error.status === 401) {
      return errorResponse(401, "pi_authentication_failed");
    }
    return errorResponse(502, "pi_authentication_unavailable");
  }
}
