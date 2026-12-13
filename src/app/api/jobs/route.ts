// إنشاء مهام الحوسبة وقائمتها لطالب مصادق عليه خادميًا

import { NextResponse } from "next/server";
import { createJob, listJobs } from "@/lib/compute-service";
import { getServerConfig, JOB_PURPOSE } from "@/lib/config";
import { getPool } from "@/lib/db";
import {
  enforceRateLimit,
  errorResponse,
  readJsonBody,
  requireConfigured,
} from "@/lib/http";
import {
  authenticateRequest,
  piErrorMessage,
  piErrorStatus,
} from "@/lib/payment-service";

export const dynamic = "force-dynamic";

// إنشاء مهمة بانتظار دفع U2A بسعر الخادم فقط
export async function POST(request: Request) {
  const limited = enforceRateLimit(request, "jobs-create", 10);
  if (limited) return limited;
  const notConfigured = requireConfigured();
  if (notConfigured) return notConfigured;
  // حد أكبر لاستيعاب صورة data URL محدودة الحجم في منطق التحقق
  const body = await readJsonBody(request, 2_200_000);
  if (!body) return errorResponse(400, "invalid_body");
  const db = getPool();
  if (!db) return errorResponse(503, "server_not_configured");
  try {
    const user = await authenticateRequest(request, db);
    const config = getServerConfig();
    const created = await createJob(
      db,
      user.uid,
      body.taskType,
      body.input,
      config.jobPrice,
    );
    if ("error" in created) {
      return errorResponse(created.status ?? 422, created.error);
    }
    return NextResponse.json({
      ok: true,
      jobId: created.jobId,
      microCount: created.microCount,
      price: config.jobPrice,
      purpose: JOB_PURPOSE,
      status: created.status,
      billedFromBalance: created.billedFromBalance,
    });
  } catch (error) {
    return errorResponse(piErrorStatus(error), piErrorMessage(error));
  }
}

// مهام الطالب الأخيرة من قاعدة البيانات
export async function GET(request: Request) {
  const limited = enforceRateLimit(request, "jobs-list", 60);
  if (limited) return limited;
  const notConfigured = requireConfigured();
  if (notConfigured) return notConfigured;
  const db = getPool();
  if (!db) return errorResponse(503, "server_not_configured");
  try {
    const user = await authenticateRequest(request, db);
    return NextResponse.json({ ok: true, jobs: await listJobs(db, user.uid) });
  } catch (error) {
    return errorResponse(piErrorStatus(error), piErrorMessage(error));
  }
}
