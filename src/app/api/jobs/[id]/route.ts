// حالة مهمة واحدة وتقدمها الحقيقي لصاحبها فقط

import { NextResponse } from "next/server";
import { getJobWithProgress } from "@/lib/compute-service";
import { getPool } from "@/lib/db";
import { enforceRateLimit, errorResponse, requireConfigured } from "@/lib/http";
import {
  authenticateRequest,
  piErrorMessage,
  piErrorStatus,
} from "@/lib/payment-service";

export const dynamic = "force-dynamic";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// جلب المهمة إن كانت للطالب المصادق عليه
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const limited = enforceRateLimit(request, "job-get", 120);
  if (limited) return limited;
  const notConfigured = requireConfigured();
  if (notConfigured) return notConfigured;
  const { id } = await context.params;
  if (!UUID_PATTERN.test(id)) return errorResponse(400, "invalid_job_id");
  const db = getPool();
  if (!db) return errorResponse(503, "server_not_configured");
  try {
    const user = await authenticateRequest(request, db);
    const job = await getJobWithProgress(db, id);
    if (!job || job.requester_uid !== user.uid) {
      return errorResponse(404, "job_not_found");
    }
    return NextResponse.json({ ok: true, job });
  } catch (error) {
    return errorResponse(piErrorStatus(error), piErrorMessage(error));
  }
}
