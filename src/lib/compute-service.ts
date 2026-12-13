// خدمة مهام الحوسبة: إنشاء وتقسيم وإسناد وتوافق ومستحقات، كلها في قاعدة البيانات

import type { Pool, PoolClient } from "pg";
import {
  consensusDecision,
  NODE_TTL_SECONDS,
  validateAndChunkJob,
  workerReward,
  type MicroPayload,
} from "./compute-logic";
import {
  sanitizeCapabilities,
  type NodeCapabilities,
} from "./rental-logic";
import { p2Stats } from "./p2-service";
import { p3Stats } from "./p3-service";
import { p4Stats } from "./p4-service";
import { p5Stats } from "./p5-service";

export const LEASE_SECONDS = 180;

export interface JobRow {
  id: string;
  requester_uid: string;
  task_type: string;
  status: string;
  price: string;
  payment_id: string | null;
  result: unknown;
  created_at: string;
}

// إنشاء مهمة بانتظار الدفع مع قطعها المصغرة في معاملة واحدة
export async function createJob(
  db: Pool,
  requesterUid: string,
  taskType: unknown,
  input: unknown,
  price: number,
): Promise<{ jobId: string; microCount: number } | { error: string }> {
  const validation = validateAndChunkJob(taskType, input);
  if (!validation.ok) return { error: validation.reason };
  const client = await db.connect();
  try {
    await client.query("begin");
    const job = await client.query<{ id: string }>(
      `insert into jobs (requester_uid, task_type, price, input_meta)
       values ($1, $2, $3, $4::jsonb) returning id`,
      [requesterUid, taskType, price, JSON.stringify(validation.meta)],
    );
    const jobId = job.rows[0].id;
    for (let seq = 0; seq < validation.micros.length; seq += 1) {
      await client.query(
        `insert into micro_jobs (job_id, seq, payload) values ($1, $2, $3::jsonb)`,
        [jobId, seq, JSON.stringify(validation.micros[seq])],
      );
    }
    await client.query("commit");
    return { jobId, microCount: validation.micros.length };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

// جلب مهمة مع تقدم قطعها الحقيقي
export async function getJobWithProgress(db: Pool, jobId: string) {
  const job = await db.query<JobRow>(
    `select id, requester_uid, task_type, status, price, payment_id, result, created_at
     from jobs where id = $1`,
    [jobId],
  );
  if (job.rows.length === 0) return null;
  const micros = await db.query<{ status: string; count: string }>(
    `select status, count(*)::text as count from micro_jobs where job_id = $1 group by status`,
    [jobId],
  );
  const progress: Record<string, number> = {};
  let total = 0;
  for (const row of micros.rows) {
    progress[row.status] = Number(row.count);
    total += Number(row.count);
  }
  return { ...job.rows[0], price: Number(job.rows[0].price), progress, totalMicros: total };
}

// قائمة مهام الطالب الأخيرة
export async function listJobs(db: Pool, requesterUid: string) {
  const rows = await db.query<JobRow>(
    `select id, requester_uid, task_type, status, price, payment_id, result, created_at
     from jobs where requester_uid = $1 order by created_at desc limit 20`,
    [requesterUid],
  );
  return rows.rows.map((row) => ({ ...row, price: Number(row.price) }));
}

// حفظ قدرات حقيقية معلنة من متصفح العقدة؛ قبل ترحيل المرحلة الثالثة يُتجاهل بصمت
async function saveCapabilities(
  db: Pool,
  piUid: string,
  capabilitiesInput: unknown,
): Promise<NodeCapabilities> {
  const caps = sanitizeCapabilities(capabilitiesInput);
  await db
    .query(
      `update nodes set cpu_cores = $2, device_memory_gb = $3, connection_type = $4,
         downlink_mbps = $5, rtt_ms = $6, platform = $7,
         capabilities = $8::jsonb, capabilities_updated_at = now(),
         session_uptime_seconds = $9
       where pi_uid = $1`,
      [
        piUid,
        caps.cpuCores,
        caps.deviceMemoryGb,
        caps.connectionType,
        caps.downlinkMbps,
        caps.rttMs,
        caps.platform,
        JSON.stringify(caps),
        caps.sessionUptimeSeconds,
      ],
    )
    .catch(() => undefined);
  return caps;
}

// تسجيل عقدة عامل مع مواصفاتها الحقيقية أو تحديث نبضها
export async function registerNode(
  db: Pool,
  piUid: string,
  label: string,
  capabilitiesInput?: unknown,
) {
  const row = await db.query(
    `insert into nodes (pi_uid, label) values ($1, $2)
     on conflict (pi_uid) do update set label = excluded.label, status = 'online', last_seen_at = now()
     returning id, label, status, tasks_done, tasks_failed`,
    [piUid, label.slice(0, 60) || "worker"],
  );
  const capabilities = await saveCapabilities(db, piUid, capabilitiesInput);
  return { ...row.rows[0], capabilities };
}

// نبض عقدة: الشبكة تعرف توفرها من آخر نبض فقط، مع تحديث قدراتها الحية
export async function heartbeatNode(
  db: Pool,
  piUid: string,
  capabilitiesInput?: unknown,
) {
  const row = await db.query(
    `insert into nodes (pi_uid, label) values ($1, 'worker')
     on conflict (pi_uid) do update set status = 'online', last_seen_at = now()
     returning id, status, last_seen_at`,
    [piUid],
  );
  if (capabilitiesInput !== undefined) {
    await saveCapabilities(db, piUid, capabilitiesInput);
  }
  return row.rows[0];
}

// إيقاف صريح: تخرج العقدة من المتاحة فورًا وتُعاد قطعها المؤجرة للشبكة
export async function stopNode(db: Pool, piUid: string) {
  const client = await db.connect();
  try {
    await client.query("begin");
    await client.query(
      `update assignments set status = 'expired'
       where worker_uid = $1 and status = 'leased'`,
      [piUid],
    );
    await client.query(
      `update nodes set status = 'offline' where pi_uid = $1`,
      [piUid],
    );
    await client.query("commit");
    return { status: "offline" };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

// الشبكة تحدد العقد المتاحة تلقائيًا: صمت أطول من TTL يعني موت العقدة،
// فتُطفأ حالتها وتُنهى إيجاراتها وتعود قطعها متاحة لعقد حية أخرى
async function reapDeadNodes(client: PoolClient): Promise<void> {
  await client.query(
    `update assignments a set status = 'expired'
     from nodes n
     where a.worker_uid = n.pi_uid and a.status = 'leased'
       and n.last_seen_at <= now() - ($1 || ' seconds')::interval`,
    [String(NODE_TTL_SECONDS)],
  );
  await client.query(
    `update nodes set status = 'offline'
     where status = 'online'
       and last_seen_at <= now() - ($1 || ' seconds')::interval`,
    [String(NODE_TTL_SECONDS)],
  );
}

// إنهاء الإيجارات المنتهية وإعادة إدراج قطعها
async function expireLeases(client: PoolClient): Promise<void> {
  await reapDeadNodes(client);
  await client.query(
    `update assignments set status = 'expired'
     where status = 'leased' and expires_at < now()`,
  );
}

// استلام قطعة للعامل: ليست مهمته، ولم يعمل عليها، وتحتاج عاملًا إضافيًا
export async function claimMicroJob(db: Pool, workerUid: string) {
  const client = await db.connect();
  try {
    await client.query("begin");
    await expireLeases(client);
    await client.query(
      `update nodes set last_seen_at = now(), status = 'online' where pi_uid = $1`,
      [workerUid],
    );
    const candidate = await client.query<{
      id: string;
      payload: MicroPayload;
      task_type: string;
    }>(
      `select m.id, m.payload, j.task_type
       from micro_jobs m join jobs j on j.id = m.job_id
       where j.status = 'running'
         and m.status in ('pending', 'assigned', 'tiebreak')
         and j.requester_uid <> $1
         and not exists (
           select 1 from assignments a
           where a.micro_job_id = m.id and a.worker_uid = $1
             and a.status in ('leased', 'submitted')
         )
         and (
           select count(*) from assignments a
           where a.micro_job_id = m.id and a.status in ('leased', 'submitted')
         ) < case when m.status = 'tiebreak' then 3 else 2 end
       order by m.created_at asc
       limit 1
       for update of m skip locked`,
      [workerUid],
    );
    if (candidate.rows.length === 0) {
      await client.query("commit");
      return null;
    }
    const micro = candidate.rows[0];
    const assignment = await client.query<{ id: string; expires_at: string }>(
      `insert into assignments (micro_job_id, worker_uid, expires_at)
       values ($1, $2, now() + ($3 || ' seconds')::interval)
       on conflict (micro_job_id, worker_uid) do update
         set status = 'leased', leased_at = now(),
             expires_at = now() + ($3 || ' seconds')::interval, submitted_at = null
       returning id, expires_at`,
      [micro.id, workerUid, String(LEASE_SECONDS)],
    );
    await client.query(
      `update micro_jobs set status = case when status = 'pending' then 'assigned' else status end,
         updated_at = now() where id = $1`,
      [micro.id],
    );
    await client.query("commit");
    return {
      assignmentId: assignment.rows[0].id,
      microJobId: micro.id,
      taskType: micro.task_type,
      payload: micro.payload,
      expiresAt: assignment.rows[0].expires_at,
    };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

// تجميع نتيجة المهمة عند انتهاء كل قطعها
async function maybeFinishJob(client: PoolClient, jobId: string): Promise<void> {
  const pending = await client.query<{ count: string }>(
    `select count(*)::text as count from micro_jobs
     where job_id = $1 and status not in ('accepted', 'failed')`,
    [jobId],
  );
  if (Number(pending.rows[0].count) > 0) return;
  const micros = await client.query<{
    seq: number;
    status: string;
    accepted_result: unknown;
  }>(
    `select seq, status, accepted_result from micro_jobs where job_id = $1 order by seq`,
    [jobId],
  );
  const job = await client.query<{ task_type: string }>(
    `select task_type from jobs where id = $1`,
    [jobId],
  );
  const accepted = micros.rows.filter((m) => m.status === "accepted");
  let aggregate: unknown = null;
  if (job.rows[0]?.task_type === "word_count") {
    aggregate = {
      totalWords: accepted.reduce(
        (sum, m) => sum + Number((m.accepted_result as { words?: number })?.words ?? 0),
        0,
      ),
      chunks: micros.rows.map((m) => m.accepted_result),
    };
  } else {
    aggregate = { chunks: micros.rows.map((m) => m.accepted_result) };
  }
  const status = accepted.length === micros.rows.length ? "completed" : "failed";
  await client.query(
    `update jobs set status = $2, result = $3::jsonb, completed_at = now(), updated_at = now()
     where id = $1 and status = 'running'`,
    [jobId, status, JSON.stringify(aggregate)],
  );
}

// تسليم نتيجة عامل وتطبيق التوافق والسمعة والمستحقات عند الحسم
export async function submitResult(
  db: Pool,
  workerUid: string,
  assignmentId: string,
  result: Record<string, unknown>,
  resultHash: string,
): Promise<{ status: string; winners?: string[] } | { error: string }> {
  const client = await db.connect();
  try {
    await client.query("begin");
    await client.query(
      `update nodes set last_seen_at = now(), status = 'online' where pi_uid = $1`,
      [workerUid],
    );
    const assignment = await client.query<{
      micro_job_id: string;
      status: string;
      expires_at: string;
    }>(
      `select micro_job_id, status, expires_at from assignments
       where id = $1 and worker_uid = $2 for update`,
      [assignmentId, workerUid],
    );
    if (assignment.rows.length === 0) {
      await client.query("rollback");
      return { error: "assignment_not_found" };
    }
    const row = assignment.rows[0];
    if (row.status === "submitted") {
      // إعادة تسليم آمنة عند التكرار دون احتساب مزدوج
      await client.query("commit");
      return { status: "already_submitted" };
    }
    if (row.status !== "leased" || new Date(row.expires_at) < new Date()) {
      await client.query(
        `update assignments set status = 'expired' where id = $1`,
        [assignmentId],
      );
      await client.query("commit");
      return { error: "assignment_expired" };
    }
    await client.query(
      `insert into results (assignment_id, micro_job_id, worker_uid, result, result_hash)
       values ($1, $2, $3, $4::jsonb, $5)
       on conflict (assignment_id) do nothing`,
      [assignmentId, row.micro_job_id, workerUid, JSON.stringify(result), resultHash],
    );
    await client.query(
      `update assignments set status = 'submitted', submitted_at = now() where id = $1`,
      [assignmentId],
    );

    const votes = await client.query<{
      worker_uid: string;
      result_hash: string;
      result: unknown;
      id: string;
    }>(
      `select worker_uid, result_hash, result, id from results
       where micro_job_id = $1 order by created_at`,
      [row.micro_job_id],
    );
    const decision = consensusDecision(
      votes.rows.map((v) => ({ workerUid: v.worker_uid, hash: v.result_hash })),
    );

    if (decision.state === "tiebreak") {
      await client.query(
        `update micro_jobs set status = 'tiebreak', updated_at = now() where id = $1`,
        [row.micro_job_id],
      );
    } else if (decision.state === "accepted" || decision.state === "failed") {
      const micro = await client.query<{ job_id: string }>(
        `select job_id from micro_jobs where id = $1`,
        [row.micro_job_id],
      );
      const jobId = micro.rows[0].job_id;
      const job = await client.query<{ price: string; micro_count: string }>(
        `select j.price, (select count(*)::text from micro_jobs where job_id = j.id) as micro_count
         from jobs j where j.id = $1`,
        [jobId],
      );
      const winners = decision.state === "accepted" ? decision.winners : [];
      const reward = workerReward(
        Number(job.rows[0].price),
        Number(job.rows[0].micro_count),
        Math.max(winners.length, 1),
      );
      const winningResult = votes.rows.find((v) => v.result_hash === (decision.state === "accepted" ? decision.hash : ""));
      await client.query(
        `update micro_jobs set status = $2, accepted_hash = $3, accepted_result = $4::jsonb,
           updated_at = now() where id = $1`,
        [
          row.micro_job_id,
          decision.state,
          decision.state === "accepted" ? decision.hash : null,
          winningResult ? JSON.stringify(winningResult.result) : null,
        ],
      );
      for (const vote of votes.rows) {
        const won = winners.includes(vote.worker_uid);
        await client.query(
          `update results set verdict = $2, reward = $3 where id = $1`,
          [vote.id, won ? "accepted" : "rejected", won ? reward : 0],
        );
        if (won) {
          await client.query(
            `update users set pending_balance = pending_balance + $2,
               total_earned = total_earned + $2,
               reputation = least(200, reputation + 1), updated_at = now()
             where pi_uid = $1`,
            [vote.worker_uid, reward],
          );
          await client.query(
            `update nodes set tasks_done = tasks_done + 1 where pi_uid = $1`,
            [vote.worker_uid],
          );
        } else {
          await client.query(
            `update users set reputation = greatest(0, reputation - 5), updated_at = now()
             where pi_uid = $1`,
            [vote.worker_uid],
          );
          await client.query(
            `update nodes set tasks_failed = tasks_failed + 1 where pi_uid = $1`,
            [vote.worker_uid],
          );
        }
      }
      await maybeFinishJob(client, jobId);
    }
    await client.query("commit");
    return {
      status: decision.state,
      winners: decision.state === "accepted" ? decision.winners : [],
    };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

// إحصاءات الشبكة الحقيقية: تُحصد العقد الميتة أولًا فلا تُعدّ متاحة أبدًا
export async function networkStats(db: Pool) {
  const client = await db.connect();
  try {
    await client.query("begin");
    await reapDeadNodes(client);
    const stats = await client.query<Record<string, string>>(
      `select
         (select count(*) from jobs)::text as jobs_total,
         (select count(*) from jobs where status = 'running')::text as jobs_running,
         (select count(*) from jobs where status = 'completed')::text as jobs_completed,
         (select count(*) from micro_jobs where status = 'accepted')::text as micros_accepted,
         (select count(*) from nodes
           where status = 'online'
             and last_seen_at > now() - ($1 || ' seconds')::interval)::text as nodes_online,
         (select count(*) from nodes)::text as nodes_total,
         (select count(*) from users)::text as users_total,
         (select coalesce(sum(amount), 0) from payouts where status = 'completed')::text as paid_out,
         (select coalesce(sum(pending_balance), 0) from users)::text as pending_total`,
      [String(NODE_TTL_SECONDS)],
    );
    await client.query("commit");
    const row = stats.rows[0];
    const base = Object.fromEntries(
      Object.entries(row).map(([key, value]) => [key, Number(value)]),
    );
    // إحصاءات الكراء الحية؛ قبل ترحيل المرحلة الثالثة تبقى صفرًا صادقًا
    try {
      const rentals = await db.query<Record<string, string>>(
        `select
           (select count(*) from rental_sessions where status = 'active')::text as rentals_active,
           (select count(*) from rental_sessions where status = 'completed')::text as rentals_completed,
           (select coalesce(sum(total_price), 0) from rental_sessions
             where escrow_status = 'held')::text as escrow_held`,
      );
      Object.assign(
        base,
        Object.fromEntries(
          Object.entries(rentals.rows[0]).map(([key, value]) => [
            key,
            Number(value),
          ]),
        ),
      );
    } catch {
      Object.assign(base, { rentals_active: 0, rentals_completed: 0, escrow_held: 0 });
    }
    // إحصاءات P2 الحية؛ قبل ترحيلها تبقى صفرًا صادقًا
    const p2 = await p2Stats(db).catch(() => null);
    const p3 = await p3Stats(db).catch(() => null);
    const p4 = await p4Stats(db).catch(() => null);
    const p5 = await p5Stats(db).catch(() => null);
    return {
      ...base,
      providers_online: 0,
      providers_total: 0,
      sites_total: 0,
      cdn_assets: 0,
      cdn_bytes_served_by_nodes: 0,
      cdn_node_hits: 0,
      cdn_origin_serves: 0,
      cdn_cached_copies: 0,
      ...(p2 ?? {}),
      servers_running: 0,
      servers_total: 0,
      servers_billed_pi: 0,
      metering_receipts: 0,
      ...(p3 ?? {}),
      functions_total: 0,
      invocations_total: 0,
      invocations_completed: 0,
      functions_billed_pi: 0,
      avg_cold_start_ms: 0,
      ...(p4 ?? {}),
      buckets_total: 0,
      storage_objects: 0,
      storage_plain_bytes: 0,
      shards_stored: 0,
      shards_total: 0,
      shard_repairs: 0,
      challenges_passed: 0,
      challenges_failed: 0,
      storage_billed_pi: 0,
      ...(p5 ?? {}),
    };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}
