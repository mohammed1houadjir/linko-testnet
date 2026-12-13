// عمليات العامل: تسجيل عقدة واستلام قطعة وتسليم نتيجة

import { NextResponse } from "next/server";
import { isValidResultHash } from "@/lib/compute-logic";
import {
  claimMicroJob,
  heartbeatNode,
  registerNode,
  stopNode,
  submitResult,
} from "@/lib/compute-service";
import { autoPayout } from "@/lib/a2u";
import { rentalHeartbeat, settleRentals } from "@/lib/rental-service";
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
import { isRecord } from "@/lib/validation";

export const dynamic = "force-dynamic";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// إجراء عامل واحد بحسب action مع مصادقة خادمية دائمًا
export async function POST(request: Request) {
  const limited = enforceRateLimit(request, "worker", 120);
  if (limited) return limited;
  const notConfigured = requireConfigured();
  if (notConfigured) return notConfigured;
  const body = await readJsonBody(request, 65_536);
  if (!body || typeof body.action !== "string") {
    return errorResponse(400, "invalid_worker_action");
  }
  const db = getPool();
  if (!db) return errorResponse(503, "server_not_configured");
  try {
    const user = await authenticateRequest(request, db);
    if (body.action === "register") {
      const label = typeof body.label === "string" ? body.label : "worker";
      const node = await registerNode(db, user.uid, label, body.capabilities);
      // صرف أوتوماتيكي لأي مستحقات سابقة بلغت الحد الأدنى عند بدء العقدة
      const payout = await autoPayout(db, user.uid);
      return NextResponse.json({ ok: true, node, payout });
    }
    if (body.action === "heartbeat") {
      // نبض دوري: به تعرف الشبكة أن العقدة متاحة فعلًا
      const node = await heartbeatNode(db, user.uid, body.capabilities);
      // نبض الجلسة إثبات تنفيذ، والتسوية أوتوماتيكية عند الانتهاء أو الموت
      await rentalHeartbeat(db, user.uid);
      await settleRentals(db).catch(() => undefined);
      return NextResponse.json({ ok: true, node });
    }
    if (body.action === "stop") {
      const node = await stopNode(db, user.uid);
      return NextResponse.json({ ok: true, node });
    }
    if (body.action === "claim") {
      await heartbeatNode(db, user.uid, body.capabilities);
      const assignment = await claimMicroJob(db, user.uid);
      return NextResponse.json({ ok: true, assignment });
    }
    if (body.action === "submit") {
      if (
        typeof body.assignmentId !== "string" ||
        !UUID_PATTERN.test(body.assignmentId) ||
        !isRecord(body.result) ||
        !isValidResultHash(body.resultHash)
      ) {
        return errorResponse(400, "invalid_result");
      }
      const outcome = await submitResult(
        db,
        user.uid,
        body.assignmentId,
        body.result,
        body.resultHash,
      );
      if ("error" in outcome) return errorResponse(422, outcome.error);
      // صرف أوتوماتيكي للفائزين فور قبول النتيجة دون أي زر
      const payouts =
        outcome.status === "accepted" && outcome.winners
          ? await Promise.all(outcome.winners.map((uid) => autoPayout(db, uid)))
          : [];
      return NextResponse.json({ ok: true, ...outcome, payouts });
    }
    return errorResponse(400, "invalid_worker_action");
  } catch (error) {
    return errorResponse(piErrorStatus(error), piErrorMessage(error));
  }
}
