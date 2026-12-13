// خدمة P3: توظيف خوادم الحاويات على عقد المزودين وقياسها وفوترتها من الرصيد

import type { Pool, PoolClient } from "pg";
import { isMissingTable, recordNonce, verifyEnvelope, PROVIDER_TTL_SECONDS } from "./p2-service";
import { logFailover } from "./failover-log";
import type { SignedEnvelope } from "./p2-logic";
import {
  chooseNode,
  downtimeCreditPi,
  FAILOVER_SECONDS,
  GRACE_SECONDS,
  isValidServerName,
  meteringChargePi,
  parseWeights,
  sanitizeEnvVars,
  validateServerSource,
  type NodeCandidate,
  type ServerPlan,
} from "./p3-logic";
import { checkQuota } from "./p7-service";
import { detectAbuse } from "./p7-logic";

export async function p3Ready(db: Pool): Promise<boolean> {
  try {
    await db.query("select 1 from servers limit 1");
    return true;
  } catch (error) {
    if (isMissingTable(error)) return false;
    throw error;
  }
}

async function listPlans(db: Pool): Promise<ServerPlan[]> {
  const rows = await db.query<{
    id: string;
    cpu_cores: string;
    ram_mb: number;
    disk_gb: number;
    price_per_hour_pi: string;
  }>(
    "select id, cpu_cores, ram_mb, disk_gb, price_per_hour_pi from server_plans where active order by price_per_hour_pi",
  );
  return rows.rows.map((r) => ({
    id: r.id,
    cpuCores: Number(r.cpu_cores),
    ramMb: r.ram_mb,
    diskGb: r.disk_gb,
    pricePerHourPi: Number(r.price_per_hour_pi),
  }));
}

// مرشحو التوظيف ببيانات حقيقية: مواصفات وفحوص 30 يومًا وقياسات حديثة
async function candidates(db: Pool, excludeProviderId?: string): Promise<NodeCandidate[]> {
  const rows = await db.query<Record<string, unknown>>(
    `select p.id, p.status, p.runtimes, p.specs, p.load, p.probation, p.reputation,
       p.price_per_hour_pi,
       (p.status = 'online' and p.last_announce_at > now() - ($1 || ' seconds')::interval) as online,
       (select avg(case when ok then 1 else 0 end) from probes
         where provider_id = p.id and created_at > now() - interval '30 days') as uptime_30d,
       (select latency_ms from benchmarks where provider_id = p.id
         order by measured_at desc limit 1) as latency_ms,
       (select coalesce(jsonb_agg(cpu_score order by measured_at desc), '[]'::jsonb)
          from (select cpu_score, measured_at from benchmarks
                where provider_id = p.id and cpu_score is not null
                order by measured_at desc limit 10) recent) as benchmark_scores,
       (select count(*) from servers s where s.provider_id = p.id
          and s.status in ('placing','running'))::int as running_servers
     from providers p
     where ($2::uuid is null or p.id <> $2)
     order by p.last_announce_at desc limit 100`,
    [String(PROVIDER_TTL_SECONDS), excludeProviderId ?? null],
  );
  return rows.rows.map((r) => {
    const specs = (r.specs ?? {}) as Record<string, unknown>;
    const load = (r.load ?? {}) as Record<string, unknown>;
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
    return {
      providerId: String(r.id),
      online: r.online === true,
      quarantined: r.status === "quarantined",
      runtimes: Array.isArray(r.runtimes) ? (r.runtimes as string[]) : [],
      probation: r.probation === true,
      cpuCores: num(specs.cpuCores),
      ramFreeMb: num(load.ramFreeMb),
      ramTotalMb: num(specs.ramTotalMb),
      reputation: Number(r.reputation ?? 100),
      uptime30d: r.uptime_30d === null ? null : Number(r.uptime_30d),
      latencyMs: r.latency_ms === null ? null : Number(r.latency_ms),
      pricePerHourPi:
        r.price_per_hour_pi === null ? null : Number(r.price_per_hour_pi),
      benchmarkScores: Array.isArray(r.benchmark_scores)
        ? (r.benchmark_scores as unknown[]).map(Number).filter(Number.isFinite)
        : [],
      runningServers: Number(r.running_servers ?? 0),
    };
  });
}

// توظيف خادم: فلاتر صلبة ثم أعلى درجة، وكل قرار في سجل التوظيف
async function placeServer(
  db: Pool,
  serverId: string,
  plan: ServerPlan,
  excludeProviderId?: string,
  reason = "initial",
): Promise<string | null> {
  const nodes = await candidates(db, excludeProviderId);
  const { chosen, evaluations } = chooseNode(nodes, plan, parseWeights());
  for (const evaluation of evaluations) {
    await db.query(
      `insert into placement_log (server_id, provider_id, decision, reason, score, breakdown)
       values ($1,$2,$3,$4,$5,$6::jsonb)`,
      [
        serverId,
        evaluation.providerId,
        chosen && evaluation.providerId === chosen.providerId ? "chosen" : "rejected",
        evaluation.rejected ?? reason,
        evaluation.breakdown?.total ?? null,
        JSON.stringify(evaluation.breakdown ?? {}),
      ],
    );
  }
  if (!chosen) {
    await db.query(
      "insert into placement_log (server_id, decision, reason) values ($1,'no_candidate',$2)",
      [serverId, reason],
    );
    await db.query(
      "update servers set status = 'pending_placement', provider_id = null, updated_at = now() where id = $1",
      [serverId],
    );
    return null;
  }
  const breakdown = evaluations.find((e) => e.providerId === chosen.providerId)?.breakdown;
  await db.query(
    "update placements set status = 'ended', ended_at = now() where server_id = $1 and status = 'active'",
    [serverId],
  );
  await db.query(
    `insert into placements (server_id, provider_id, score, breakdown, reason)
     values ($1,$2,$3,$4::jsonb,$5)`,
    [serverId, chosen.providerId, breakdown?.total ?? 0, JSON.stringify(breakdown ?? {}), reason],
  );
  await db.query(
    `update servers set provider_id = $2, status = 'placing', failure_reason = null,
       updated_at = now() where id = $1`,
    [serverId, chosen.providerId],
  );
  return chosen.providerId;
}

// خصم من الرصيد الموحد بسجل حركات؛ يعيد false إن لم يكفِ الرصيد
async function debitBalance(
  client: PoolClient,
  piUid: string,
  amount: number,
  reference: string,
): Promise<boolean> {
  if (amount <= 0) return true;
  const updated = await client.query<{ balance: string }>(
    `update prepaid_balances set balance = balance - $2, updated_at = now()
     where pi_uid = $1 and balance >= $2 returning balance`,
    [piUid, amount],
  );
  if (!updated.rows[0]) return false;
  await client.query(
    `insert into balance_ledger (pi_uid, kind, amount, balance_after, reference)
     values ($1, 'debit', $2, $3, $4)`,
    [piUid, -amount, Number(updated.rows[0].balance), reference],
  );
  return true;
}

async function creditBalance(
  client: PoolClient,
  piUid: string,
  amount: number,
  reference: string,
): Promise<void> {
  if (amount <= 0) return;
  const updated = await client.query<{ balance: string }>(
    `insert into prepaid_balances (pi_uid, balance) values ($1, $2)
     on conflict (pi_uid) do update
       set balance = prepaid_balances.balance + excluded.balance, updated_at = now()
     returning balance`,
    [piUid, amount],
  );
  await client.query(
    `insert into balance_ledger (pi_uid, kind, amount, balance_after, reference)
     values ($1, 'refund', $2, $3, $4)`,
    [piUid, amount, Number(updated.rows[0].balance), reference],
  );
}

// إنشاء خادم حاوية: يتحقق من المصدر والخطة والرصيد ثم يوظفه أوتوماتيكيًا
export async function createServer(db: Pool, ownerUid: string, input: Record<string, unknown>) {
  if (!isValidServerName(input.name)) return { error: "invalid_server_name", status: 400 };
  const source = validateServerSource(input.sourceType, input.sourceRef);
  if (!source) return { error: "invalid_server_source", status: 400 };
  if (detectAbuse(`${String(input.name ?? "")} ${String(input.sourceRef ?? "")}`)) {
    return { error: "abuse_pattern_detected", status: 403 };
  }
  if (!(await checkQuota(db, "servers", ownerUid).catch(() => true))) {
    return { error: "quota_exceeded", status: 429 };
  }
  const envVars = sanitizeEnvVars(input.envVars);
  if (!envVars) return { error: "invalid_env_vars", status: 400 };
  const plans = await listPlans(db);
  const plan = plans.find((p) => p.id === input.planId);
  if (!plan) return { error: "invalid_plan", status: 400 };
  // ساعة واحدة على الأقل في الرصيد قبل التوظيف، والخصم الفعلي بالقياس
  const balance = await db
    .query<{ balance: string }>("select balance from prepaid_balances where pi_uid = $1", [ownerUid])
    .catch((error) => {
      if (isMissingTable(error)) return { rows: [] as Array<{ balance: string }> };
      throw error;
    });
  if (Number(balance.rows[0]?.balance ?? 0) < plan.pricePerHourPi) {
    return { error: "insufficient_balance_topup_first", status: 402 };
  }
  let serverId: string;
  try {
    const inserted = await db.query<{ id: string }>(
      `insert into servers (owner_pi_uid, name, source_type, source_ref, plan_id, env_vars, auto_renew)
       values ($1,$2,$3,$4,$5,$6::jsonb,$7) returning id`,
      [
        ownerUid,
        input.name,
        source.sourceType,
        source.sourceRef,
        plan.id,
        JSON.stringify(envVars),
        input.autoRenew !== false,
      ],
    );
    serverId = inserted.rows[0].id;
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "23505") return { error: "server_name_taken", status: 409 };
    throw error;
  }
  await db.query(
    "insert into volumes (server_id, size_gb) values ($1,$2) on conflict do nothing",
    [serverId, plan.diskGb],
  );
  const providerId = await placeServer(db, serverId, plan);
  return { serverId, placed: !!providerId, status: providerId ? "placing" : "pending_placement" };
}

export async function listServers(db: Pool, ownerUid: string) {
  const [plans, rows] = await Promise.all([
    listPlans(db),
    db.query(
      `select s.id, s.name, s.source_type, s.source_ref, s.plan_id, s.status,
         s.desired_state, s.auto_renew, s.restart_count, s.last_report_at,
         s.last_logs, s.last_metrics, s.grace_until, s.total_billed_pi,
         s.downtime_credit_pi, s.failure_reason, s.created_at,
         p.label as provider_label, p.region as provider_region
       from servers s left join providers p on p.id = s.provider_id
       where s.owner_pi_uid = $1 and s.status <> 'deleted'
       order by s.created_at desc limit 50`,
      [ownerUid],
    ),
  ]);
  return { plans, servers: rows.rows };
}

// إيقاف أو تشغيل أو حذف أو إعادة نشر خادم يملكه المستخدم
export async function serverAction(
  db: Pool,
  ownerUid: string,
  serverId: unknown,
  action: unknown,
) {
  if (typeof serverId !== "string") return { error: "invalid_server", status: 400 };
  const row = await db.query<{ plan_id: string; status: string }>(
    "select plan_id, status from servers where id = $1 and owner_pi_uid = $2",
    [serverId, ownerUid],
  );
  if (!row.rows[0]) return { error: "server_not_found", status: 404 };
  if (action === "stop") {
    await db.query(
      "update servers set desired_state = 'stopped', status = 'stopped', updated_at = now() where id = $1",
      [serverId],
    );
  } else if (action === "delete") {
    await db.query(
      "update servers set desired_state = 'deleted', status = 'deleted', updated_at = now() where id = $1",
      [serverId],
    );
    await db.query(
      "update placements set status = 'ended', ended_at = now() where server_id = $1 and status = 'active'",
      [serverId],
    );
  } else if (action === "start" || action === "redeploy") {
    const plans = await listPlans(db);
    const plan = plans.find((p) => p.id === row.rows[0].plan_id);
    if (!plan) return { error: "invalid_plan", status: 400 };
    await db.query(
      "update servers set desired_state = 'running', grace_until = null, updated_at = now() where id = $1",
      [serverId],
    );
    await placeServer(db, serverId, plan, undefined, action);
  } else {
    return { error: "invalid_server_action", status: 400 };
  }
  return { ok: true };
}

// مهام خوادم للوكيل: ما يجب أن يعمل عنده الآن مع مواصفاته وبيئته
export async function agentServerTasks(db: Pool, publicKey: unknown, envelope: SignedEnvelope) {
  const verified = await verifyEnvelope(db, publicKey, envelope);
  if ("error" in verified) return verified;
  if (!verified.providerId) return { error: "announce_first", status: 409 };
  if (!(await recordNonce(db, verified.providerId, envelope.nonce))) {
    return { error: "replayed_nonce", status: 401 };
  }
  if (!(await p3Ready(db))) return { servers: [] };
  await settleServers(db).catch(() => undefined);
  const rows = await db.query<Record<string, unknown>>(
    `select s.id, s.name, s.source_type, s.source_ref, s.env_vars, s.desired_state,
       s.status, pl.cpu_cores, pl.ram_mb, pl.disk_gb
     from servers s join server_plans pl on pl.id = s.plan_id
     where s.provider_id = $1 and s.status in ('placing','running','stopped','suspended')
     limit 20`,
    [verified.providerId],
  );
  return {
    servers: rows.rows.map((r) => ({
      id: r.id,
      name: r.name,
      sourceType: r.source_type,
      sourceRef: r.source_ref,
      envVars: r.env_vars,
      desiredState: r.desired_state,
      status: r.status,
      cpuCores: Number(r.cpu_cores),
      ramMb: r.ram_mb,
      diskGb: r.disk_gb,
    })),
  };
}

// تقرير وكيل موقّع عن خادم: حالة وسجلات ومقاييس وإيصال قياس يُفوتر من الرصيد
export async function agentServerReport(db: Pool, publicKey: unknown, envelope: SignedEnvelope) {
  const verified = await verifyEnvelope(db, publicKey, envelope);
  if ("error" in verified) return verified;
  if (!verified.providerId) return { error: "announce_first", status: 409 };
  const p = envelope.payload;
  if (typeof p.serverId !== "string") return { error: "invalid_server", status: 400 };
  const server = await db.query<{
    owner_pi_uid: string;
    status: string;
    desired_state: string;
    price_per_hour_pi: string;
  }>(
    `select s.owner_pi_uid, s.status, s.desired_state, pl.price_per_hour_pi
     from servers s join server_plans pl on pl.id = s.plan_id
     where s.id = $1 and s.provider_id = $2`,
    [p.serverId, verified.providerId],
  );
  if (!server.rows[0]) return { error: "server_not_assigned", status: 404 };
  const periodSeconds =
    typeof p.periodSeconds === "number" && p.periodSeconds > 0
      ? Math.min(3600, Math.floor(p.periodSeconds))
      : 0;
  const running = p.running === true && server.rows[0].desired_state === "running";
  const charge = running
    ? meteringChargePi(Number(server.rows[0].price_per_hour_pi), periodSeconds)
    : 0;
  const client = await db.connect();
  try {
    await client.query("begin");
    // إيصال القياس مرة واحدة فقط بمفتاح nonce الموقعة
    const receipt = await client.query(
      `insert into receipts (server_id, provider_id, nonce, signature, period_seconds, charge_pi)
       values ($1,$2,$3,$4,$5,$6) on conflict (provider_id, nonce) do nothing returning id`,
      [p.serverId, verified.providerId, envelope.nonce, envelope.signature, Math.max(1, periodSeconds), charge],
    );
    if (receipt.rows.length === 0) {
      await client.query("rollback");
      return { error: "replayed_nonce", status: 401 };
    }
    let billed = 0;
    let suspended = false;
    if (charge > 0) {
      const ok = await debitBalance(
        client,
        server.rows[0].owner_pi_uid,
        charge,
        `server:${p.serverId}`,
      );
      if (ok) {
        billed = charge;
      } else {
        // نفد الرصيد: فترة سماح ثم إيقاف أوتوماتيكي في التسوية
        suspended = true;
        await client.query(
          `update servers set grace_until = coalesce(grace_until, now() + ($2 || ' seconds')::interval)
           where id = $1`,
          [p.serverId, String(GRACE_SECONDS)],
        );
      }
      await client.query(
        `insert into usage_events (server_id, provider_id, period_seconds, charge_pi, metrics)
         values ($1,$2,$3,$4,$5::jsonb)`,
        [p.serverId, verified.providerId, periodSeconds, billed, JSON.stringify(p.metrics ?? {})],
      );
    }
    await client.query(
      `update servers set
         status = case when desired_state <> 'running' then status
                       when $2 then 'running' else 'placing' end,
         container_id = coalesce($3, container_id),
         restart_count = greatest(restart_count, $4),
         last_report_at = now(),
         last_logs = coalesce($5, last_logs),
         last_metrics = $6::jsonb,
         total_billed_pi = total_billed_pi + $7,
         failure_reason = $8,
         updated_at = now()
       where id = $1`,
      [
        p.serverId,
        running,
        typeof p.containerId === "string" ? p.containerId.slice(0, 100) : null,
        typeof p.restartCount === "number" ? Math.max(0, Math.floor(p.restartCount)) : 0,
        typeof p.logs === "string" ? p.logs.slice(-4000) : null,
        JSON.stringify(p.metrics ?? {}),
        billed,
        typeof p.error === "string" ? p.error.slice(0, 300) : null,
      ],
    );
    await client.query("commit");
    await recordNonce(db, verified.providerId, envelope.nonce);
    return { recorded: true, billed, graceStarted: suspended };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

// تسوية أوتوماتيكية: إعادة جدولة عند موت عقدة مع تعويض، وإيقاف بعد السماح
export async function settleServers(db: Pool): Promise<void> {
  if (!(await p3Ready(db))) return;
  const plans = await listPlans(db);
  // خوادم تنتظر توظيفًا تحاول من جديد عند كل تسوية
  const pending = await db.query<{ id: string; plan_id: string }>(
    `select s.id, s.plan_id from servers s
     where s.status = 'pending_placement' and s.desired_state = 'running'
       and not exists (
         select 1 from placement_log l
         where l.server_id = s.id and l.decision = 'no_candidate'
           and l.created_at > now() - interval '60 seconds')
     limit 20`,
  );
  for (const row of pending.rows) {
    const plan = plans.find((p) => p.id === row.plan_id);
    if (plan) await placeServer(db, row.id, plan, undefined, "retry");
  }
  // عقدة ماتت: نبض أقدم من 90 ثانية والخادم كان يعمل عندها
  const dead = await db.query<{
    id: string;
    plan_id: string;
    provider_id: string;
    owner_pi_uid: string;
    downtime_seconds: string;
    price_per_hour_pi: string;
  }>(
    `select s.id, s.plan_id, s.provider_id, s.owner_pi_uid,
       extract(epoch from (now() - p.last_announce_at))::text as downtime_seconds,
       pl.price_per_hour_pi
     from servers s
     join providers p on p.id = s.provider_id
     join server_plans pl on pl.id = s.plan_id
     where s.status in ('placing','running') and s.desired_state = 'running'
       and p.last_announce_at < now() - ($1 || ' seconds')::interval
     limit 20`,
    [String(FAILOVER_SECONDS)],
  );
  for (const row of dead.rows) {
    const plan = plans.find((p) => p.id === row.plan_id);
    if (!plan) continue;
    const credit = downtimeCreditPi(
      Number(row.price_per_hour_pi),
      Number(row.downtime_seconds),
    );
    const client = await db.connect();
    try {
      await client.query("begin");
      await creditBalance(client, row.owner_pi_uid, credit, `downtime:${row.id}`);
      await client.query(
        "update servers set downtime_credit_pi = downtime_credit_pi + $2 where id = $1",
        [row.id, credit],
      );
      await client.query(
        `insert into placement_log (server_id, provider_id, decision, reason)
         values ($1,$2,'failover',$3)`,
        [row.id, row.provider_id, `heartbeat_lost_${Math.floor(Number(row.downtime_seconds))}s_credit_${credit}`],
      );
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
    await logFailover(db, "servers", row.id, "node_dead_reschedule", {
      fromProviderId: row.provider_id,
      downtimeSeconds: Math.floor(Number(row.downtime_seconds)),
      creditPi: credit,
    });
    const placed = await placeServer(db, row.id, plan, row.provider_id, "failover");
    if (!placed) {
      await logFailover(db, "servers", row.id, "failover_no_candidate", {});
    }
  }
  // انتهت فترة السماح والرصيد ما يزال نافدًا: إيقاف أوتوماتيكي
  const expired = await db.query<{ id: string }>(
    `update servers set status = 'suspended', desired_state = 'stopped', updated_at = now()
     where grace_until is not null and grace_until < now()
       and status in ('placing','running')
     returning id`,
  );
  for (const row of expired.rows) {
    await db.query(
      "insert into placement_log (server_id, decision, reason) values ($1,'suspended','balance_grace_expired')",
      [row.id],
    );
    await logFailover(db, "servers", row.id, "balance_grace_suspended", {});
  }
}

// سجل التوظيف العام بانهيار الدرجة لشاشة الشبكة
export async function placementLog(db: Pool) {
  const rows = await db.query(
    `select l.decision, l.reason, l.score, l.breakdown, l.created_at,
       p.label as provider_label, s.name as server_name
     from placement_log l
     left join providers p on p.id = l.provider_id
     left join servers s on s.id = l.server_id
     order by l.created_at desc limit 30`,
  );
  return rows.rows;
}

export async function p3Stats(db: Pool) {
  try {
    const row = await db.query<Record<string, string>>(
      `select
         (select count(*) from servers where status = 'running')::text as servers_running,
         (select count(*) from servers where status <> 'deleted')::text as servers_total,
         (select coalesce(sum(charge_pi),0) from usage_events)::text as servers_billed_pi,
         (select count(*) from receipts)::text as metering_receipts`,
    );
    return Object.fromEntries(
      Object.entries(row.rows[0]).map(([key, value]) => [key, Number(value)]),
    );
  } catch (error) {
    if (isMissingTable(error)) return null;
    throw error;
  }
}
