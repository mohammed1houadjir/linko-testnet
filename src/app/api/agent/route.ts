// نقطة وكيل المزود: إعلان وقياس ومهام تخزين وإيصالات، كلها موقعة بمفتاح الوكيل

import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { enforceRateLimit, errorResponse, readJsonBody } from "@/lib/http";
import {
  agentAnnounce,
  agentBenchmark,
  agentReceipt,
  agentTasks,
  p2Ready,
} from "@/lib/p2-service";
import type { SignedEnvelope } from "@/lib/p2-logic";
import { agentServerReport, agentServerTasks } from "@/lib/p3-service";
import { agentFunctionResult, agentFunctionTasks } from "@/lib/p4-service";
import { agentStorageResult, agentStorageTasks } from "@/lib/p5-service";
import { agentComputeResult, agentComputeTasks } from "@/lib/compute-service";
import { isRecord } from "@/lib/validation";

export const dynamic = "force-dynamic";

// إجراء وكيل واحد بحسب action داخل المغلف الموقع
export async function POST(request: Request) {
  const limited = enforceRateLimit(request, "agent", 240);
  if (limited) return limited;
  const db = getPool();
  if (!db) return errorResponse(503, "server_not_configured");
  const body = await readJsonBody(request, 262_144);
  if (
    !body ||
    typeof body.action !== "string" ||
    typeof body.timestamp !== "number" ||
    typeof body.nonce !== "string" ||
    typeof body.signature !== "string" ||
    !isRecord(body.payload)
  ) {
    return errorResponse(400, "invalid_envelope");
  }
  const envelope = body as unknown as SignedEnvelope;
  try {
    if (!(await p2Ready(db))) return errorResponse(503, "p2_migration_required");
    const handlers = {
      announce: agentAnnounce,
      benchmark: agentBenchmark,
      tasks: agentTasks,
      receipt: agentReceipt,
      server_tasks: agentServerTasks,
      server_report: agentServerReport,
      function_tasks: agentFunctionTasks,
      function_result: agentFunctionResult,
      storage_tasks: agentStorageTasks,
      storage_result: agentStorageResult,
      compute_tasks: agentComputeTasks,
      compute_result: agentComputeResult,
    } as const;
    const handler = handlers[envelope.action as keyof typeof handlers];
    if (!handler) return errorResponse(400, "invalid_agent_action");
    const outcome = await handler(db, body.publicKey, envelope);
    if ("error" in outcome && outcome.error) return errorResponse(outcome.status ?? 400, outcome.error);
    return NextResponse.json({ ok: true, ...outcome });
  } catch {
    return errorResponse(500, "agent_failed");
  }
}
