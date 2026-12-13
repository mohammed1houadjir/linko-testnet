// كراء السيرفرات اللامركزية: عقد متاحة حقيقية وجلسات طالب أو عامل مصادق عليه

import { NextResponse } from "next/server";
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
import {
  cancelRental,
  createRental,
  isPhase3Missing,
  listAvailableNodes,
  listMyRentals,
} from "@/lib/rental-service";

export const dynamic = "force-dynamic";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// العقد المتاحة الآن بمواصفاتها وأسعارها وجلساتي الحية
export async function GET(request: Request) {
  const limited = enforceRateLimit(request, "rentals-list", 120);
  if (limited) return limited;
  const notConfigured = requireConfigured();
  if (notConfigured) return notConfigured;
  const db = getPool();
  if (!db) return errorResponse(503, "server_not_configured");
  try {
    const user = await authenticateRequest(request, db);
    const [availableNodes, rentals] = await Promise.all([
      listAvailableNodes(db, user.uid),
      listMyRentals(db, user.uid),
    ]);
    return NextResponse.json({ ok: true, availableNodes, rentals });
  } catch (error) {
    if (isPhase3Missing(error)) {
      return errorResponse(503, "phase3_migration_required");
    }
    return errorResponse(piErrorStatus(error), piErrorMessage(error));
  }
}

// إنشاء جلسة كراء بانتظار الدفع المحجوز أو إلغاء جلسة
export async function POST(request: Request) {
  const limited = enforceRateLimit(request, "rentals-create", 20);
  if (limited) return limited;
  const notConfigured = requireConfigured();
  if (notConfigured) return notConfigured;
  const body = await readJsonBody(request);
  if (!body) return errorResponse(400, "invalid_body");
  const db = getPool();
  if (!db) return errorResponse(503, "server_not_configured");
  try {
    const user = await authenticateRequest(request, db);
    if (body.action === "cancel") {
      if (typeof body.rentalId !== "string" || !UUID_PATTERN.test(body.rentalId)) {
        return errorResponse(400, "invalid_rental_id");
      }
      const outcome = await cancelRental(db, user.uid, body.rentalId);
      if ("error" in outcome) return errorResponse(422, outcome.error);
      return NextResponse.json({ ok: true, ...outcome });
    }
    const created = await createRental(db, user.uid, {
      nodeId: body.nodeId,
      durationMinutes: body.durationMinutes,
    });
    if ("error" in created) return errorResponse(422, created.error);
    return NextResponse.json({ ok: true, ...created, status: "pending_payment" });
  } catch (error) {
    if (isPhase3Missing(error)) {
      return errorResponse(503, "phase3_migration_required");
    }
    return errorResponse(piErrorStatus(error), piErrorMessage(error));
  }
}
