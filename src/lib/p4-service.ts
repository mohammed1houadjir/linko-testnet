// خدمة P4: دوال حافة على عقد المزودين، توجيه بالأقرب، وضع موثق، فوترة من الرصيد

import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { isMissingTable, recordNonce, verifyEnvelope, PROVIDER_TTL_SECONDS } from "./p2-service";
import { logFailover } from "./failover-log";
import type { SignedEnvelope } from "./p2-logic";
import {
  ATTEMPT_LEASE_SECONDS,
  FUNCTION_NAME_RE,
  MAX_INPUT_BYTES,
  MAX_OUTPUT_BYTES,
  MAX_SOURCE_BYTES,
  decideVotes,
  initialAttempts,
  invocationChargePi,
  isWasmModule,
  parseFunctionPrice,
  rankFunctionNodes,
  sanitizeAllowlist,
  sanitizeLimits,
  type FunctionCandidate,
} from "./p4-logic";
import { checkQuota } from "./p7-service";
import { detectAbuse } from "./p7-logic";

export async function p4Ready(db: Pool): Promise<boolean> {
  try {
    await db.query("select 1 from edge_functions limit 1");
    return true;
  } catch (error) {
    if (isMissingTable(error)) return false;
    throw error;
  }
}

function sha256(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

// خصم من الرصيد الموحد مرة واحدة لكل استدعاء، أو فشل عند عدم الكفاية
async function debit(db: Pool, piUid: string, amount: number, reference: string): Promise<boolean> {
  const client = await db.connect();
  try {
    await client.query("begin");
    const updated = await client.query<{ balance: string }>(
      `update prepaid_balances set balance = balance - $2, updated_at = now()
       where pi_uid = $1 and balance >= $2 returning balance`,
      [piUid, amount],
    );
    if (!updated.rows[0]) {
      await client.query("rollback");
      return false;
    }
    await client.query(
      `insert into balance_ledger (pi_uid, kind, amount, balance_after, reference)
       values ($1, 'debit', $2, $3, $4)`,
      [piUid, -amount, Number(updated.rows[0].balance), reference],
    );
    await client.query("commit");
    return true;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

// استرداد رسم استدعاء فاشل مرة واحدة فقط
async function refundInvocation(db: Pool, invocationId: string): Promise<void> {
  const client = await db.connect();
  try {
    await client.query("begin");
    const row = await client.query<{ caller_pi_uid: string; charge_pi: string }>(
      `update invocations set refunded = true
       where id = $1 and not refunded and charge_pi > 0
       returning caller_pi_uid, charge_pi`,
      [invocationId],
    );
    if (row.rows[0]) {
      const amount = Number(row.rows[0].charge_pi);
      const balance = await client.query<{ balance: string }>(
        `insert into prepaid_balances (pi_uid, balance) values ($1, $2)
         on conflict (pi_uid) do update
           set balance = prepaid_balances.balance + excluded.balance, updated_at = now()
         returning balance`,
        [row.rows[0].caller_pi_uid, amount],
      );
      await client.query(
        `insert into balance_ledger (pi_uid, kind, amount, balance_after, reference)
         values ($1, 'refund', $2, $3, $4)`,
        [row.rows[0].caller_pi_uid, amount, Number(balance.rows[0].balance), `function:${invocationId}`],
      );
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

async function candidates(db: Pool): Promise<FunctionCandidate[]> {
  const rows = await db.query<Record<string, unknown>>(
    `select p.id, p.status, p.runtimes, p.reputation,
       (p.status = 'online' and p.last_announce_at > now() - ($1 || ' seconds')::interval) as online,
       (select latency_ms from benchmarks where provider_id = p.id
         order by measured_at desc limit 1) as latency_ms
     from providers p order by p.last_announce_at desc limit 100`,
    [String(PROVIDER_TTL_SECONDS)],
  );
  return rows.rows.map((r) => ({
    providerId: String(r.id),
    online: r.online === true,
    quarantined: r.status === "quarantined",
    runtimes: Array.isArray(r.runtimes) ? (r.runtimes as string[]) : [],
    latencyMs: r.latency_ms === null ? null : Number(r.latency_ms),
    reputation: Number(r.reputation ?? 100),
  }));
}

// إسناد محاولات لعقد لم تجرب هذا الاستدعاء بعد، بالأقرب أولًا
async function assignAttempts(
  db: Pool,
  invocationId: string,
  count: number,
  spotCheckFrom: number,
): Promise<number> {
  const ranked = rankFunctionNodes(await candidates(db));
  const tried = await db.query<{ provider_id: string }>(
    "select provider_id from invocation_attempts where invocation_id = $1",
    [invocationId],
  );
  const triedSet = new Set(tried.rows.map((r) => r.provider_id));
  let assigned = 0;
  for (const node of ranked) {
    if (assigned >= count) break;
    if (triedSet.has(node.providerId)) continue;
    await db.query(
      `insert into invocation_attempts (invocation_id, provider_id, spot_check)
       values ($1, $2, $3) on conflict do nothing`,
      [invocationId, node.providerId, assigned >= spotCheckFrom],
    );
    assigned += 1;
  }
  return assigned;
}

export async function createFunction(db: Pool, ownerUid: string, body: Record<string, unknown>) {
  const name = typeof body.name === "string" ? body.name.trim().toLowerCase() : "";
  if (!FUNCTION_NAME_RE.test(name)) return { error: "invalid_function_name", status: 400 };
  const mode = body.mode === "verified" ? "verified" : "fast";
  const sourceType = body.sourceType === "wasm" ? "wasm" : "js";
  const allowlist = sanitizeAllowlist(body.fetchAllowlist);
  if (!allowlist) return { error: "invalid_allowlist", status: 400 };
  if (typeof body.source === "string" && detectAbuse(body.source)) {
    return { error: "abuse_pattern_detected", status: 403 };
  }
  if (!(await checkQuota(db, "functions", ownerUid).catch(() => true))) {
    return { error: "quota_exceeded", status: 429 };
  }
  const limits = sanitizeLimits(body.cpuMs, body.memoryMb);
  let source: string | null = null;
  let wasm: Buffer | null = null;
  if (sourceType === "js") {
    source = typeof body.source === "string" ? body.source : "";
    if (!source.trim() || Buffer.byteLength(source) > MAX_SOURCE_BYTES) {
      return { error: "invalid_source", status: 400 };
    }
  } else {
    if (typeof body.source !== "string") return { error: "invalid_source", status: 400 };
    wasm = Buffer.from(body.source, "base64");
    if (wasm.length > MAX_SOURCE_BYTES || !isWasmModule(wasm)) {
      return { error: "invalid_wasm_module", status: 400 };
    }
  }
  const hash = sha256(wasm ?? source!);
  const row = await db.query<{ id: string }>(
    `insert into edge_functions
       (owner_pi_uid, name, mode, source_type, source, wasm, source_hash,
        fetch_allowlist, cpu_ms, memory_mb)
     values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10)
     on conflict (owner_pi_uid, name) do update set
       mode = excluded.mode, source_type = excluded.source_type,
       source = excluded.source, wasm = excluded.wasm,
       source_hash = excluded.source_hash,
       fetch_allowlist = excluded.fetch_allowlist,
       cpu_ms = excluded.cpu_ms, memory_mb = excluded.memory_mb,
       updated_at = now()
     returning id`,
    [ownerUid, name, mode, sourceType, source, wasm, hash, JSON.stringify(allowlist), limits.cpuMs, limits.memoryMb],
  );
  return { functionId: row.rows[0].id, name, mode, sourceHash: hash };
}

export async function listFunctions(db: Pool, ownerUid: string) {
  const fns = await db.query<Record<string, unknown>>(
    `select f.id, f.name, f.mode, f.source_type, f.source_hash, f.fetch_allowlist,
       f.cpu_ms, f.memory_mb, f.created_at,
       (select count(*) from invocations i where i.function_id = f.id)::int as invocations,
       (select avg(a.cold_start_ms) from invocation_attempts a
          join invocations i on i.id = a.invocation_id
         where i.function_id = f.id and a.cold_start_ms is not null) as avg_cold_start_ms
     from edge_functions f where f.owner_pi_uid = $1 order by f.created_at desc limit 50`,
    [ownerUid],
  );
  const invocations = await db.query<Record<string, unknown>>(
    `select i.id, i.function_id, f.name as function_name, i.status, i.input, i.output,
       i.output_hash, i.charge_pi, i.failure_reason, i.created_at, i.completed_at,
       (select jsonb_agg(jsonb_build_object(
          'providerId', a.provider_id, 'status', a.status, 'spotCheck', a.spot_check,
          'coldStartMs', a.cold_start_ms, 'durationMs', a.duration_ms, 'error', a.error)
          order by a.leased_at)
        from invocation_attempts a where a.invocation_id = i.id) as attempts
     from invocations i join edge_functions f on f.id = i.function_id
     where i.caller_pi_uid = $1 order by i.created_at desc limit 30`,
    [ownerUid],
  );
  return {
    pricePerInvocationPi: parseFunctionPrice(process.env.LINKO_FUNCTION_PRICE_PI),
    functions: fns.rows.map((r) => ({
      id: r.id,
      name: r.name,
      mode: r.mode,
      sourceType: r.source_type,
      sourceHash: r.source_hash,
      fetchAllowlist: r.fetch_allowlist,
      cpuMs: r.cpu_ms,
      memoryMb: r.memory_mb,
      invocations: r.invocations,
      avgColdStartMs: r.avg_cold_start_ms === null ? null : Number(r.avg_cold_start_ms),
      createdAt: r.created_at,
    })),
    invocations: invocations.rows.map((r) => ({
      id: r.id,
      functionId: r.function_id,
      functionName: r.function_name,
      status: r.status,
      input: r.input,
      output: r.output,
      outputHash: r.output_hash,
      chargePi: Number(r.charge_pi),
      failureReason: r.failure_reason,
      attempts: r.attempts ?? [],
      createdAt: r.created_at,
      completedAt: r.completed_at,
    })),
  };
}

export async function invokeFunction(db: Pool, callerUid: string, body: Record<string, unknown>) {
  const functionId = typeof body.functionId === "string" ? body.functionId : "";
  const input = typeof body.input === "string" ? body.input : "";
  if (Buffer.byteLength(input) > MAX_INPUT_BYTES) return { error: "input_too_large", status: 400 };
  const fn = await db.query<{ id: string; mode: string }>(
    "select id, mode from edge_functions where id = $1 and owner_pi_uid = $2",
    [functionId, callerUid],
  );
  if (!fn.rows[0]) return { error: "function_not_found", status: 404 };
  const charge = invocationChargePi(
    parseFunctionPrice(process.env.LINKO_FUNCTION_PRICE_PI),
    fn.rows[0].mode,
  );
  const invocation = await db.query<{ id: string }>(
    `insert into invocations (function_id, caller_pi_uid, input, status, charge_pi)
     values ($1, $2, $3, 'pending', $4) returning id`,
    [functionId, callerUid, input, charge],
  );
  const invocationId = invocation.rows[0].id;
  if (!(await debit(db, callerUid, charge, `function:${invocationId}`))) {
    await db.query(
      "update invocations set status = 'failed', failure_reason = 'insufficient_balance', charge_pi = 0, completed_at = now() where id = $1",
      [invocationId],
    );
    return { error: "insufficient_balance", status: 402 };
  }
  const needed = initialAttempts(fn.rows[0].mode, Math.random());
  const assigned = await assignAttempts(db, invocationId, needed, fn.rows[0].mode === "fast" ? 1 : 99);
  if (assigned === 0) {
    await db.query(
      "update invocations set status = 'failed', failure_reason = 'no_nodes_available', completed_at = now() where id = $1",
      [invocationId],
    );
    await refundInvocation(db, invocationId);
    return { error: "no_nodes_available", status: 503 };
  }
  await db.query("update invocations set status = 'running' where id = $1", [invocationId]);
  return { invocationId, chargePi: charge, attemptsAssigned: assigned };
}

// تسوية: انتهاء إيجارات المحاولات يعيد الإسناد لعقد أخرى، والفشل الكامل يسترد الرسم
export async function settleInvocations(db: Pool): Promise<void> {
  if (!(await p4Ready(db))) return;
  const expired = await db.query<{ id: string; invocation_id: string }>(
    `update invocation_attempts set status = 'timeout'
     where status = 'leased'
       and leased_at < now() - ($1 || ' seconds')::interval
     returning id, invocation_id`,
    [String(ATTEMPT_LEASE_SECONDS)],
  );
  const affected = [...new Set(expired.rows.map((r) => r.invocation_id))];
  for (const invocationId of affected) {
    const inv = await db.query<{ status: string; mode: string }>(
      `select i.status, f.mode from invocations i
       join edge_functions f on f.id = i.function_id where i.id = $1`,
      [invocationId],
    );
    if (!inv.rows[0] || inv.rows[0].status !== "running") continue;
    const active = await db.query<{ count: string }>(
      "select count(*)::text as count from invocation_attempts where invocation_id = $1 and status in ('leased','submitted')",
      [invocationId],
    );
    const needed = inv.rows[0].mode === "verified" ? 2 : 1;
    if (Number(active.rows[0].count) < needed) {
      const assigned = await assignAttempts(
        db,
        invocationId,
        needed - Number(active.rows[0].count),
        99,
      );
      await logFailover(db, "functions", invocationId, "attempt_timeout_reassigned", {
        assigned,
      });
      if (assigned === 0 && Number(active.rows[0].count) === 0) {
        await db.query(
          "update invocations set status = 'failed', failure_reason = 'nodes_timed_out', completed_at = now() where id = $1 and status = 'running'",
          [invocationId],
        );
        await refundInvocation(db, invocationId);
        await logFailover(db, "functions", invocationId, "invocation_failed_refund", {
          reason: "nodes_timed_out",
        });
      }
    }
  }
}

// حسم استدعاء بعد كل نتيجة: تصويت، عقوبة كاذب، محاولة حاسمة عند التعادل
async function decideInvocation(db: Pool, invocationId: string): Promise<void> {
  const inv = await db.query<{ status: string; mode: string }>(
    `select i.status, f.mode from invocations i
     join edge_functions f on f.id = i.function_id where i.id = $1`,
    [invocationId],
  );
  if (!inv.rows[0] || inv.rows[0].status !== "running") return;
  const attempts = await db.query<Record<string, unknown>>(
    `select provider_id, status, output, output_hash, spot_check
     from invocation_attempts where invocation_id = $1`,
    [invocationId],
  );
  const votes = attempts.rows
    .filter((a) => a.status === "submitted" || a.status === "accepted")
    .map((a) => ({
      providerId: String(a.provider_id),
      outputHash: a.output_hash ? String(a.output_hash) : null,
      spotCheck: a.spot_check === true,
    }));
  const decision = decideVotes(inv.rows[0].mode, votes);
  if (decision.decided && decision.winningHash) {
    const winner = attempts.rows.find((a) => a.output_hash === decision.winningHash);
    await db.query(
      `update invocations set status = 'completed', output = $2, output_hash = $3,
         completed_at = now() where id = $1 and status = 'running'`,
      [invocationId, winner?.output ?? null, decision.winningHash],
    );
    await db.query(
      `update invocation_attempts set status = case
         when output_hash = $2 then 'accepted' else 'rejected' end
       where invocation_id = $1 and status = 'submitted'`,
      [invocationId, decision.winningHash],
    );
    for (const loser of decision.losers) {
      await db.query(
        "update providers set reputation = greatest(0, reputation - 5) where id = $1",
        [loser],
      );
    }
  } else if (decision.needTiebreak) {
    const leased = attempts.rows.some((a) => a.status === "leased");
    if (!leased) await assignAttempts(db, invocationId, 1, 99);
  }
}

// مهام دوال مسندة لهذا الوكيل باتصال صادر
export async function agentFunctionTasks(db: Pool, publicKey: unknown, envelope: SignedEnvelope) {
  const verified = await verifyEnvelope(db, publicKey, envelope);
  if ("error" in verified) return verified;
  if (!verified.providerId) return { error: "announce_first", status: 409 };
  if (!(await recordNonce(db, verified.providerId, envelope.nonce))) {
    return { error: "replayed_nonce", status: 401 };
  }
  if (!(await p4Ready(db))) return { functionTasks: [] };
  await settleInvocations(db).catch(() => undefined);
  const rows = await db.query<Record<string, unknown>>(
    `select a.id as attempt_id, i.id as invocation_id, i.input,
       f.name, f.source_type, f.source, f.wasm, f.source_hash,
       f.fetch_allowlist, f.cpu_ms, f.memory_mb
     from invocation_attempts a
     join invocations i on i.id = a.invocation_id
     join edge_functions f on f.id = i.function_id
     where a.provider_id = $1 and a.status = 'leased' and i.status = 'running'
     order by a.leased_at limit 10`,
    [verified.providerId],
  );
  return {
    functionTasks: rows.rows.map((r) => ({
      attemptId: r.attempt_id,
      invocationId: r.invocation_id,
      input: r.input,
      name: r.name,
      sourceType: r.source_type,
      source: r.source_type === "wasm" ? (r.wasm as Buffer).toString("base64") : r.source,
      sourceHash: r.source_hash,
      fetchAllowlist: r.fetch_allowlist,
      cpuMs: r.cpu_ms,
      memoryMb: r.memory_mb,
    })),
  };
}

// نتيجة تنفيذ موقعة: البصمة تُحسب خادميًا من المخرجات لا تُؤخذ من الوكيل
export async function agentFunctionResult(db: Pool, publicKey: unknown, envelope: SignedEnvelope) {
  const verified = await verifyEnvelope(db, publicKey, envelope);
  if ("error" in verified) return verified;
  if (!verified.providerId) return { error: "announce_first", status: 409 };
  if (!(await recordNonce(db, verified.providerId, envelope.nonce))) {
    return { error: "replayed_nonce", status: 401 };
  }
  const p = envelope.payload;
  if (typeof p.attemptId !== "string") return { error: "invalid_attempt", status: 400 };
  const output = typeof p.output === "string" ? p.output : null;
  if (output !== null && Buffer.byteLength(output) > MAX_OUTPUT_BYTES) {
    return { error: "output_too_large", status: 400 };
  }
  const num = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(v, 600_000) : null;
  const updated = await db.query<{ invocation_id: string }>(
    `update invocation_attempts set
       status = case when $3::text is null then 'failed' else 'submitted' end,
       output = $3, output_hash = $4, cold_start_ms = $5, duration_ms = $6,
       error = $7, submitted_at = now()
     where id = $1 and provider_id = $2 and status = 'leased'
     returning invocation_id`,
    [
      p.attemptId,
      verified.providerId,
      output,
      output === null ? null : sha256(output),
      num(p.coldStartMs),
      num(p.durationMs),
      typeof p.error === "string" ? p.error.slice(0, 300) : null,
    ],
  );
  if (!updated.rows[0]) return { error: "attempt_not_leased", status: 409 };
  const invocationId = updated.rows[0].invocation_id;
  if (output === null) {
    // فشل تنفيذ: بديل أوتوماتيكي على عقدة أخرى أو فشل واسترداد
    const active = await db.query<{ count: string }>(
      "select count(*)::text as count from invocation_attempts where invocation_id = $1 and status in ('leased','submitted')",
      [invocationId],
    );
    if (Number(active.rows[0].count) === 0) {
      const assigned = await assignAttempts(db, invocationId, 1, 99);
      if (assigned === 0) {
        await db.query(
          "update invocations set status = 'failed', failure_reason = 'execution_failed', completed_at = now() where id = $1 and status = 'running'",
          [invocationId],
        );
        await refundInvocation(db, invocationId);
        await logFailover(db, "functions", invocationId, "invocation_failed_refund", {
          reason: "execution_failed",
        });
      } else {
        await logFailover(db, "functions", invocationId, "execution_failed_reassigned", {
          assigned,
        });
      }
    }
  } else {
    await decideInvocation(db, invocationId);
  }
  return { recorded: true };
}

export async function p4Stats(db: Pool) {
  const row = await db.query<Record<string, string>>(
    `select
       (select count(*) from edge_functions)::text as functions_total,
       (select count(*) from invocations)::text as invocations_total,
       (select count(*) from invocations where status = 'completed')::text as invocations_completed,
       (select coalesce(sum(charge_pi), 0) from invocations
         where status = 'completed')::text as functions_billed_pi,
       (select coalesce(avg(cold_start_ms), 0) from invocation_attempts
         where cold_start_ms is not null)::text as avg_cold_start_ms`,
  );
  return Object.fromEntries(
    Object.entries(row.rows[0]).map(([k, v]) => [k, Number(v)]),
  );
}
