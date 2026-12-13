// نقطة إبلاغ إساءة لمستخدم مصادق عليه، بحصة يومية وسجل تدقيق
import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { enforceRateLimit, errorResponse, readJsonBody, requireConfigured } from "@/lib/http";
import { authenticateRequest, piErrorMessage, piErrorStatus } from "@/lib/payment-service";
import { createAbuseReport } from "@/lib/p7-service";

export const dynamic = "force-dynamic";

const CATEGORIES = ["mining", "spam", "illegal_content", "abuse", "other"];

// إنشاء بلاغ بعد تحقق خادمي من هوية Pi
export async function POST(request: Request) {
  const limited = enforceRateLimit(request, "abuse-report", 10);
  if (limited) return limited;
  const notConfigured = requireConfigured();
  if (notConfigured) return notConfigured;
  const db = getPool();
  if (!db) return errorResponse(503, "server_not_configured");
  const body = await readJsonBody(request);
  if (!body || typeof body.category !== "string" || !CATEGORIES.includes(body.category)
      || typeof body.description !== "string"
      || body.description.trim().length < 3 || body.description.length > 2000) {
    return errorResponse(400, "invalid_abuse_report");
  }
  try {
    const user = await authenticateRequest(request, db);
    const result = await createAbuseReport(db, {
      reporterUid: user.uid,
      category: body.category,
      entityType: typeof body.entityType === "string" ? body.entityType.slice(0, 64) : undefined,
      entityId: typeof body.entityId === "string" ? body.entityId.slice(0, 128) : undefined,
      description: body.description.trim(),
    });
    if ("error" in result) {
      return errorResponse(result.error === "quota_exceeded" ? 429 : 503, result.error);
    }
    return NextResponse.json({ ok: true, reportId: result.id });
  } catch (error) {
    return errorResponse(piErrorStatus(error), piErrorMessage(error));
  }
}
