// خدمة مهام الحوسبة: إنشاء وتقسيم وإسناد وتوافق ومستحقات، كلها في قاعدة البيانات

import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  AGENT_TASK_TYPES,
  canonicalJson,
  consensusDecision,
  failureRefundPi,
  jobProgressPercent,
  NODE_TTL_SECONDS,
  validateAndChunkJob,
  workerReward,
  type MicroPayload,
} from "./compute-logic";
import { logFailover } from "./failover-log";
import { autoPayout } from "./a2u";
import { isMissingTable, recordNonce, verifyEnvelope } from "./p2-service";
import type { SignedEnvelope } from "./p2-logic";
import {
  sanitizeCapabilities,
  type NodeCapabilities,
} from "./rental-logic";
import { p2Stats } from "./p2-service";
import { p3Stats } from "./p3-service";
import { p4Stats } from "./p4-service";
import { p5Stats } from "./p5-service";
import { p7Stats } from "./p7-service";
import { checkQuota } from "./p7-service";

export const LEASE_SECONDS = 180;
// مهمة جارية أطول من يوم دون حسم تُفشل قطعها الباقية ويُسترد نصيبها
export const JOB_TTL_SECONDS = 24 * 3600;

// جاهزية ترحيل P6؛ قبلها تعمل الحوسبة القديمة بدفع U2A كما كانت
export async function p6Ready(db: Pool): Promise<boolean> {
  try {
    await db.query("select billed_from_balance from jobs limit 1");
    await db.query("select 1 from failover_events limit 1");
    return true;
  } catch (error) {
    const code =
      error && typeof error === "object" && "code" in error
        ? String((error as { code?: unknown }).code)
        : "";
    if (code === "42P01" || code === "42703") return false;
    throw error;
  }
}

export interface JobRow {
  id: string;
  requester_uid: string;
  task_type: string;
  status: string;
  price: string;
  payment_id: string | null;
  result: unknown;
  created_at: string;
  billed_from_balance?: boolean;
  refund_pi?: string;
}

// إنشاء مهمة حوسبة دفعية: خصم فوري من الرصيد الموحد وتشغيل مباشر عند جاهزية P6،
// وقبل الترحيل المسار القديم بانتظار دفع U2A دون كسر أي مهمة قائمة
export async function createJob(
  db: Pool,
  requesterUid: string,
  taskType: unknown,
  input: unknown,
  price: number,
): Promise<
  | { jobId: string; microCount: number; status: string; billedFromBalance: boolean }
  | { error: string; status?: number }
> {
  const validation = validateAndChunkJob(taskType, input);
  if (!validation.ok) return { error: validation.reason };
  if (!(await checkQuota(db, "runningJobs", requesterUid).catch(() => true))) {
    return { error: "quota_exceeded", status: 429 };
  }
  const ready = await p6Ready(db).catch(() => false);
  const client = await db.connect();
  try {
    await client.query("begin");
    let billedFromBalance = false;
    if (ready) {
      // الخصم وإنشاء المهمة في معاملة واحدة: لا مهمة دون دفع ولا خصم دون مهمة
      const debit = await client.query<{ balance: string }>(
        `update prepaid_balances set balance = balance - $2, updated_at = now()
         where pi_uid = $1 and balance >= $2 returning balance`,
        [requesterUid, price],
      ).catch((error: unknown) => {
        if (isMissingTable(error)) return { rows: [] as Array<{ balance: string }> };
        throw error;
      });
      if (!debit.rows[0]) {
        await client.query("rollback");
        return { error: "insufficient_balance", status: 402 };
      }
      billedFromBalance = true;
      await client.query(
        `insert into balance_ledger (pi_uid, kind, amount, balance_after, reference)
         values ($1, 'debit', $2, $3, 'compute:job')`,
        [requesterUid, -price, Number(debit.rows[0].balance)],
      );
    }
    const job = ready
      ? await client.query<{ id: string }>(
          `insert into jobs (requester_uid, task_type, price, input_meta, status, billed_from_balance)
           values ($1, $2, $3, $4::jsonb, 'running', $5) returning id`,
          [requesterUid, taskType, price, JSON.stringify(validation.meta), billedFromBalance],
        )
      : await client.query<{ id: string }>(
          `insert into jobs (requester_uid, task_type, price, input_meta)
           values ($1, $2, $3, $4::jsonb) returning id`,
          [requesterUid, taskType, price, JSON.stringify(validation.meta)],
        );
    const jobId = job.rows[0].id;
    if (billedFromBalance) {
      await client.query(
        `update balance_ledger set reference = $2
         where id = (select id from balance_ledger
                     where pi_uid = $1 and reference = 'compute:job'
                     order by created_at desc limit 1)`,
        [requesterUid, `compute:${jobId}`],
      );
    }
    for (let seq = 0; seq < validation.micros.length; seq += 1) {
      await client.query(
        `insert into micro_jobs (job_id, seq, payload) values ($1, $2, $3::jsonb)`,
        [jobId, seq, JSON.stringify(validation.micros[seq])],
      );
    }
    await client.query("commit");
    return {
      jobId,
      microCount: validation.micros.length,
      status: billedFromBalance ? "running" : "pending_payment",
      billedFromBalance,
    };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    const code = (error as { code?: string }).code;
    // نوع مهمة جديد قبل ترحيل P6: رسالة صادقة بدل خطأ خادم
    if (code === "23514") return { error: "p6_migration_required", status: 503 };
    throw error;
  } finally {
    client.release();
  }
}

// أعمدة المهمة مع تدهور صادق قبل ترحيل P6
async function selectJobs(db: Pool, where: string, params: unknown[]) {
  const base = `select id, requester_uid, task_type, status, price, payment_id,
       result, created_at, %EXTRA%
       (select count(*) from micro_jobs m where m.job_id = jobs.id)::int as total_micros,
       (select count(*) from micro_jobs m where m.job_id = jobs.id
          and m.status = 'accepted')::int as accepted_micros,
       (select count(*) from micro_jobs m where m.job_id = jobs.id
          and m.status = 'failed')::int as failed_micros
     from jobs ${where}`;
  try {
    return await db.query<Record<string, unknown>>(
      base.replace("%EXTRA%", "billed_from_balance, refund_pi,"),
      params,
    );
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code !== "42703") throw error;
    return db.query<Record<string, unknown>>(base.replace("%EXTRA%", ""), params);
  }
}

function shapeJob(row: Record<string, unknown>) {
  const total = Number(row.total_micros ?? 0);
  const accepted = Number(row.accepted_micros ?? 0);
  return {
    ...row,
    id: String(row.id),
    requester_uid: String(row.requester_uid),
    task_type: String(row.task_type),
    status: String(row.status),
    result: row.result ?? null,
    created_at: String(row.created_at),
    price: Number(row.price),
    refund_pi: Number(row.refund_pi ?? 0),
    billed_from_balance: row.billed_from_balance === true,
    totalMicros: total,
    acceptedMicros: accepted,
    failedMicros: Number(row.failed_micros ?? 0),
    // شريط تقدم حقيقي: قطع موثقة من مجموع القطع في قاعدة البيانات
    progressPercent: jobProgressPercent(accepted, total),
  };
}

// جلب مهمة مع تقدم قطعها الحقيقي
export async function getJobWithProgress(db: Pool, jobId: string) {
  const job = await selectJobs(db, "where id = $1", [jobId]);
  if (job.rows.length === 0) return null;
  const micros = await db.query<{ status: string; count: string }>(
    `select status, count(*)::text as count from micro_jobs where job_id = $1 group by status`,
    [jobId],
  );
  const progress: Record<string, number> = {};
  for (const row of micros.rows) progress[row.status] = Number(row.count);
  return { ...shapeJob(job.rows[0]), progress };
}

// قائمة مهام الطالب الأخيرة مع تقدمها الحقيقي
export async function listJobs(db: Pool, requesterUid: string) {
  const rows = await selectJobs(
    db,
    "where requester_uid = $1 order by created_at desc limit 20",
    [requesterUid],
  );
  return rows.rows.map(shapeJob);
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
  const dead = await client.query<{ pi_uid: string }>(
    `update nodes set status = 'offline'
     where status = 'online'
       and last_seen_at <= now() - ($1 || ' seconds')::interval
     returning pi_uid`,
    [String(NODE_TTL_SECONDS)],
  );
  for (const node of dead.rows) {
    await logFailover(client, "compute", node.pi_uid, "browser_node_dead", {
      ttlSeconds: NODE_TTL_SECONDS,
    });
  }
}

// إنهاء الإيجارات المنتهية وإعادة إدراج قطعها لعقد أخرى، مع حدث تجاوز حقيقي
async function expireLeases(client: PoolClient): Promise<number> {
  await reapDeadNodes(client);
  const expired = await client.query<{ id: string }>(
    `update assignments set status = 'expired'
     where status = 'leased' and expires_at < now()
     returning id`,
  );
  if (expired.rows.length > 0) {
    await logFailover(client, "compute", null, "leases_requeued", {
      count: expired.rows.length,
    });
  }
  return expired.rows.length;
}

// استلام قطعة للعامل: ليست مهمته، ولم يعمل عليها، وتحتاج عاملًا إضافيًا
export async function claimMicroJob(db: Pool, workerUid: string) {
  const ready = await p6Ready(db).catch(() => false);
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
         ${"" /* مالك وكيل صوّت على القطعة لا يصوت ثانية من متصفحه */}
         and ${ready ? `not exists (
           select 1 from assignments a join providers pr on pr.id = a.provider_id
           where a.micro_job_id = m.id and pr.owner_pi_uid = $1
             and a.status in ('leased', 'submitted')
         )` : "true"}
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

// تجميع نتيجة المهمة عند انتهاء كل قطعها واسترداد نصيب القطع الفاشلة مرة واحدة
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
  const job = await client.query<{
    task_type: string;
    status: string;
    price: string;
    requester_uid: string;
    payment_id: string | null;
  }>(
    `select task_type, status, price, requester_uid, payment_id
     from jobs where id = $1 for update`,
    [jobId],
  );
  if (!job.rows[0] || job.rows[0].status !== "running") return;
  const accepted = micros.rows.filter((m) => m.status === "accepted");
  const failedCount = micros.rows.length - accepted.length;
  let aggregate: unknown = null;
  if (job.rows[0].task_type === "word_count") {
    aggregate = {
      totalWords: accepted.reduce(
        (sum, m) => sum + Number((m.accepted_result as { words?: number })?.words ?? 0),
        0,
      ),
      chunks: micros.rows.map((m) => m.accepted_result),
    };
  } else if (
    job.rows[0].task_type === "text_transform" ||
    (job.rows[0].task_type === "data_convert" &&
      micros.rows.some(
        (m) => typeof (m.accepted_result as { output?: unknown })?.output === "string",
      ))
  ) {
    // مخرجات القطع بترتيبها الأصلي، والفاشلة فراغ صريح لا نص مخترع
    aggregate = {
      output: micros.rows
        .map((m) =>
          typeof (m.accepted_result as { output?: unknown })?.output === "string"
            ? String((m.accepted_result as { output: string }).output)
            : "",
        )
        .join("\n"),
      chunks: micros.rows.map((m) => m.accepted_result),
    };
  } else if (job.rows[0].task_type === "data_convert") {
    aggregate = {
      rows: micros.rows.flatMap(
        (m) =>
          ((m.accepted_result as { rows?: unknown[] })?.rows ?? []) as unknown[],
      ),
      chunks: micros.rows.map((m) => m.accepted_result),
    };
  } else {
    aggregate = { chunks: micros.rows.map((m) => m.accepted_result) };
  }
  const status = failedCount === 0 ? "completed" : "failed";
  await client.query(
    `update jobs set status = $2, result = $3::jsonb, completed_at = now(), updated_at = now()
     where id = $1 and status = 'running'`,
    [jobId, status, JSON.stringify(aggregate)],
  );
  if (failedCount === 0) return;
  // استرداد نسبي مرة واحدة: للرصيد إن فوتر منه، وإلا مستحقات قابلة للصرف A2U
  const refund = failureRefundPi(
    Number(job.rows[0].price),
    failedCount,
    micros.rows.length,
  );
  if (refund <= 0) return;
  let billedFromBalance = false;
  await client.query("savepoint linko_p6_refund");
  try {
    const flags = await client.query<{ billed_from_balance: boolean; refunded_at: string | null }>(
      "select billed_from_balance, refunded_at from jobs where id = $1",
      [jobId],
    );
    if (flags.rows[0]?.refunded_at) return;
    billedFromBalance = flags.rows[0]?.billed_from_balance === true;
    await client.query(
      "update jobs set refund_pi = $2, refunded_at = now() where id = $1",
      [jobId, refund],
    );
    await client.query("release savepoint linko_p6_refund");
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code !== "42703") throw error;
    // قبل ترحيل P6 لا أعمدة استرداد؛ مهمة U2A القديمة تُسترد مستحقات فقط
    await client.query("rollback to savepoint linko_p6_refund");
  }
  if (billedFromBalance) {
    const balance = await client.query<{ balance: string }>(
      `insert into prepaid_balances (pi_uid, balance) values ($1, $2)
       on conflict (pi_uid) do update
         set balance = prepaid_balances.balance + excluded.balance, updated_at = now()
       returning balance`,
      [job.rows[0].requester_uid, refund],
    );
    await client.query(
      `insert into balance_ledger (pi_uid, kind, amount, balance_after, reference)
       values ($1, 'refund', $2, $3, $4)`,
      [job.rows[0].requester_uid, refund, Number(balance.rows[0].balance), `compute:${jobId}`],
    );
  } else if (job.rows[0].payment_id) {
    await client.query(
      `update users set pending_balance = pending_balance + $2, updated_at = now()
       where pi_uid = $1`,
      [job.rows[0].requester_uid, refund],
    );
  } else {
    return;
  }
  await logFailover(client, "compute", jobId, "job_failed_refund", {
    refundPi: refund,
    failedMicros: failedCount,
    totalMicros: micros.rows.length,
  });
}

// هوية منفذ قطعة: عامل متصفح Pi أو عقدة مزود خارجية
interface ExecutorIdentity {
  workerUid?: string;
  providerId?: string;
}

function identityKey(vote: { worker_uid: string | null; provider_id?: string | null }): string {
  return vote.provider_id ? `provider:${vote.provider_id}` : String(vote.worker_uid);
}

// تسليم نتيجة وتطبيق التوافق والسمعة والمستحقات عند الحسم، للمتصفح والمزود معًا
async function submitAssignment(
  db: Pool,
  identity: ExecutorIdentity,
  assignmentId: string,
  result: Record<string, unknown>,
  resultHash: string,
): Promise<{ status: string; winners?: string[] } | { error: string }> {
  // البصمة تُتحقق خادميًا من النتيجة نفسها، لا تُؤخذ من ادعاء المنفذ
  const canonicalHash = createHash("sha256").update(canonicalJson(result)).digest("hex");
  const plainHash = createHash("sha256").update(JSON.stringify(result)).digest("hex");
  if (resultHash !== canonicalHash && resultHash !== plainHash) {
    return { error: "result_hash_mismatch" };
  }
  const client = await db.connect();
  try {
    await client.query("begin");
    if (identity.workerUid) {
      await client.query(
        `update nodes set last_seen_at = now(), status = 'online' where pi_uid = $1`,
        [identity.workerUid],
      );
    }
    const assignment = identity.providerId
      ? await client.query<{ micro_job_id: string; status: string; expires_at: string }>(
          `select micro_job_id, status, expires_at from assignments
           where id = $1 and provider_id = $2 for update`,
          [assignmentId, identity.providerId],
        )
      : await client.query<{ micro_job_id: string; status: string; expires_at: string }>(
          `select micro_job_id, status, expires_at from assignments
           where id = $1 and worker_uid = $2 for update`,
          [assignmentId, identity.workerUid],
        );
    if (assignment.rows.length === 0) {
      await client.query("rollback");
      return { error: "assignment_not_found" };
    }
    const row = assignment.rows[0];
    if (row.status === "submitted") {
      await client.query("commit");
      return { status: "already_submitted" };
    }
    if (row.status !== "leased" || new Date(row.expires_at) < new Date()) {
      await client.query(
        `update assignments set status = 'expired' where id = $1`,
        [assignmentId],
      );
      await logFailover(client, "compute", assignmentId, "lease_expired_on_submit", {});
      await client.query("commit");
      return { error: "assignment_expired" };
    }
    if (identity.providerId) {
      await client.query(
        `insert into results (assignment_id, micro_job_id, worker_uid, provider_id, result, result_hash)
         values ($1, $2, null, $3, $4::jsonb, $5)
         on conflict (assignment_id) do nothing`,
        [assignmentId, row.micro_job_id, identity.providerId, JSON.stringify(result), resultHash],
      );
    } else {
      await client.query(
        `insert into results (assignment_id, micro_job_id, worker_uid, result, result_hash)
         values ($1, $2, $3, $4::jsonb, $5)
         on conflict (assignment_id) do nothing`,
        [assignmentId, row.micro_job_id, identity.workerUid, JSON.stringify(result), resultHash],
      );
    }
    await client.query(
      `update assignments set status = 'submitted', submitted_at = now() where id = $1`,
      [assignmentId],
    );

    // أصوات القطعة من المتصفح والمزودين معًا؛ قبل P6 لا عمود مزود أصلًا
    let votes: Array<{
      worker_uid: string | null;
      provider_id: string | null;
      result_hash: string;
      result: unknown;
      id: string;
    }>;
    await client.query("savepoint linko_p6_votes");
    try {
      const selected = await client.query<{
        worker_uid: string | null;
        provider_id: string | null;
        result_hash: string;
        result: unknown;
        id: string;
      }>(
        `select worker_uid, provider_id, result_hash, result, id from results
         where micro_job_id = $1 order by created_at`,
        [row.micro_job_id],
      );
      votes = selected.rows;
      await client.query("release savepoint linko_p6_votes");
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code !== "42703") throw error;
      await client.query("rollback to savepoint linko_p6_votes");
      const selected = await client.query<{
        worker_uid: string | null;
        result_hash: string;
        result: unknown;
        id: string;
      }>(
        `select worker_uid, result_hash, result, id from results
         where micro_job_id = $1 order by created_at`,
        [row.micro_job_id],
      );
      votes = selected.rows.map((v) => ({ ...v, provider_id: null }));
    }
    const decision = consensusDecision(
      votes.map((v) => ({ workerUid: identityKey(v), hash: v.result_hash })),
    );

    if (decision.state === "tiebreak") {
      await client.query(
        `update micro_jobs set status = 'tiebreak', updated_at = now() where id = $1`,
        [row.micro_job_id],
      );
      await logFailover(client, "compute", row.micro_job_id, "tiebreak_needed", {});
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
      const winningResult = votes.find(
        (v) => v.result_hash === (decision.state === "accepted" ? decision.hash : ""),
      );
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
      for (const vote of votes) {
        const won = winners.includes(identityKey(vote));
        await client.query(
          `update results set verdict = $2, reward = $3 where id = $1`,
          [vote.id, won ? "accepted" : "rejected", won ? reward : 0],
        );
        if (vote.provider_id) {
          // مكافأة المزود لمالكه المرتبط بحساب Pi؛ غير المرتبط تُسجل ولا تُصرف
          await client.query(
            `update providers set reputation = ${won ? "least(200, reputation + 1)" : "greatest(0, reputation - 5)"}
             where id = $1`,
            [vote.provider_id],
          );
          if (won && reward > 0) {
            await client.query(
              `update users set pending_balance = pending_balance + $2,
                 total_earned = total_earned + $2, updated_at = now()
               where pi_uid = (select owner_pi_uid from providers where id = $1)`,
              [vote.provider_id, reward],
            );
          }
        } else if (vote.worker_uid) {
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
      }
      if (decision.state === "failed") {
        await logFailover(client, "compute", row.micro_job_id, "micro_failed_consensus", {
          jobId,
        });
      }
      await maybeFinishJob(client, jobId);
    }
    await client.query("commit");
    return {
      status: decision.state,
      // مستخدمو Pi الفائزون فقط، لصرف A2U الأوتوماتيكي عند المستدعي
      winners:
        decision.state === "accepted"
          ? votes
              .filter((v) => decision.winners.includes(identityKey(v)) && v.worker_uid)
              .map((v) => String(v.worker_uid))
          : [],
    };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

// تسليم نتيجة عامل متصفح Pi
export async function submitResult(
  db: Pool,
  workerUid: string,
  assignmentId: string,
  result: Record<string, unknown>,
  resultHash: string,
): Promise<{ status: string; winners?: string[] } | { error: string }> {
  return submitAssignment(db, { workerUid }, assignmentId, result, resultHash);
}

// قطعة حوسبة نصية لوكيل مزود: ليست مهمة مالكه، ولم يجربها، وتحتاج منفذًا إضافيًا
export async function agentComputeTasks(
  db: Pool,
  publicKey: unknown,
  envelope: SignedEnvelope,
) {
  const verified = await verifyEnvelope(db, publicKey, envelope);
  if ("error" in verified) return verified;
  if (!verified.providerId) return { error: "announce_first", status: 409 };
  if (!(await recordNonce(db, verified.providerId, envelope.nonce))) {
    return { error: "replayed_nonce", status: 401 };
  }
  if (!(await p6Ready(db).catch(() => false))) return { computeTasks: [] };
  const provider = await db.query<{
    owner_pi_uid: string | null;
    runtimes: unknown;
    status: string;
  }>("select owner_pi_uid, runtimes, status from providers where id = $1", [
    verified.providerId,
  ]);
  const runtimes = Array.isArray(provider.rows[0]?.runtimes)
    ? (provider.rows[0].runtimes as string[])
    : [];
  if (!runtimes.includes("micro-jobs") || provider.rows[0]?.status === "quarantined") {
    return { computeTasks: [] };
  }
  const ownerUid = provider.rows[0]?.owner_pi_uid ?? null;
  const client = await db.connect();
  try {
    await client.query("begin");
    await expireLeases(client);
    const candidate = await client.query<{
      id: string;
      payload: MicroPayload;
      task_type: string;
    }>(
      `select m.id, m.payload, j.task_type
       from micro_jobs m join jobs j on j.id = m.job_id
       where j.status = 'running'
         and j.task_type = any($3::text[])
         and m.status in ('pending', 'assigned', 'tiebreak')
         and ($2::text is null or j.requester_uid <> $2)
         and not exists (
           select 1 from assignments a
           where a.micro_job_id = m.id
             and (a.provider_id = $1 or ($2::text is not null and a.worker_uid = $2))
             and a.status in ('leased', 'submitted')
         )
         and (
           select count(*) from assignments a
           where a.micro_job_id = m.id and a.status in ('leased', 'submitted')
         ) < case when m.status = 'tiebreak' then 3 else 2 end
       order by m.created_at asc
       limit 1
       for update of m skip locked`,
      [verified.providerId, ownerUid, [...AGENT_TASK_TYPES]],
    );
    if (candidate.rows.length === 0) {
      await client.query("commit");
      return { computeTasks: [] };
    }
    const micro = candidate.rows[0];
    const assignment = await client.query<{ id: string; expires_at: string }>(
      `insert into assignments (micro_job_id, worker_uid, provider_id, expires_at)
       values ($1, null, $2, now() + ($3 || ' seconds')::interval)
       on conflict (micro_job_id, provider_id) where provider_id is not null
       do update set status = 'leased', leased_at = now(),
         expires_at = now() + ($3 || ' seconds')::interval, submitted_at = null
       returning id, expires_at`,
      [micro.id, verified.providerId, String(LEASE_SECONDS)],
    );
    await client.query(
      `update micro_jobs set status = case when status = 'pending' then 'assigned' else status end,
         updated_at = now() where id = $1`,
      [micro.id],
    );
    await client.query("commit");
    return {
      computeTasks: [
        {
          assignmentId: assignment.rows[0].id,
          microJobId: micro.id,
          taskType: micro.task_type,
          payload: micro.payload,
          expiresAt: assignment.rows[0].expires_at,
        },
      ],
    };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

// نتيجة قطعة موقعة من وكيل مزود بنفس توافق المتصفح ومكافآته
export async function agentComputeResult(
  db: Pool,
  publicKey: unknown,
  envelope: SignedEnvelope,
) {
  const verified = await verifyEnvelope(db, publicKey, envelope);
  if ("error" in verified) return verified;
  if (!verified.providerId) return { error: "announce_first", status: 409 };
  if (!(await recordNonce(db, verified.providerId, envelope.nonce))) {
    return { error: "replayed_nonce", status: 401 };
  }
  const p = envelope.payload;
  if (
    typeof p.assignmentId !== "string" ||
    !p.result ||
    typeof p.result !== "object" ||
    Array.isArray(p.result) ||
    typeof p.resultHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(p.resultHash)
  ) {
    return { error: "invalid_compute_result", status: 400 };
  }
  const outcome = await submitAssignment(
    db,
    { providerId: verified.providerId },
    p.assignmentId,
    p.result as Record<string, unknown>,
    p.resultHash,
  );
  if ("error" in outcome) return { error: outcome.error, status: 422 };
  if (outcome.status === "accepted") {
    // صرف أوتوماتيكي لمالك الوكيل المرتبط ولفائزي المتصفح دون أي زر
    const owner = await db.query<{ owner_pi_uid: string | null }>(
      "select owner_pi_uid from providers where id = $1",
      [verified.providerId],
    );
    const payoutUids = new Set(outcome.winners ?? []);
    if (owner.rows[0]?.owner_pi_uid) payoutUids.add(owner.rows[0].owner_pi_uid);
    await Promise.all([...payoutUids].map((uid) => autoPayout(db, uid)));
  }
  return { recorded: true, status: outcome.status, winners: outcome.winners ?? [] };
}

// تسوية حوسبة: إيجارات منتهية، مهام عالقة أطول من يوم، ومهام لم تُحسم رغم انتهاء قطعها
export async function settleCompute(db: Pool): Promise<void> {
  const client = await db.connect();
  try {
    await client.query("begin");
    await expireLeases(client);
    // مهام بانتظار دفع قديمة تُلغى بصدق بدل بقائها معلقة للأبد
    const stalePending = await client.query<{ id: string }>(
      `update jobs set status = 'cancelled', updated_at = now()
       where status = 'pending_payment'
         and created_at < now() - ($1 || ' seconds')::interval
       returning id`,
      [String(JOB_TTL_SECONDS)],
    );
    for (const job of stalePending.rows) {
      await logFailover(client, "compute", job.id, "stale_pending_cancelled", {});
    }
    // مهام جارية تجاوزت اليوم: قطعها الباقية فاشلة ويُسترد نصيبها في الحسم
    const staleRunning = await client.query<{ id: string }>(
      `select id from jobs
       where status = 'running'
         and created_at < now() - ($1 || ' seconds')::interval
       limit 20`,
      [String(JOB_TTL_SECONDS)],
    );
    for (const job of staleRunning.rows) {
      await client.query(
        `update assignments set status = 'expired'
         where status = 'leased' and micro_job_id in
           (select id from micro_jobs where job_id = $1)`,
        [job.id],
      );
      await client.query(
        `update micro_jobs set status = 'failed', updated_at = now()
         where job_id = $1 and status not in ('accepted', 'failed')`,
        [job.id],
      );
      await logFailover(client, "compute", job.id, "job_ttl_expired", {
        ttlSeconds: JOB_TTL_SECONDS,
      });
      await maybeFinishJob(client, job.id);
    }
    // فجوة انهيار: قطع منتهية كلها ومهمة ما تزال جارية
    const unfinished = await client.query<{ id: string }>(
      `select j.id from jobs j
       where j.status = 'running'
         and not exists (
           select 1 from micro_jobs m
           where m.job_id = j.id and m.status not in ('accepted', 'failed'))
       limit 20`,
      [],
    );
    for (const job of unfinished.rows) {
      await maybeFinishJob(client, job.id);
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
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
      ...(await p6Stats(db).catch(() => ({
        failover_events: 0,
        compute_billed_pi: 0,
        compute_refunded_pi: 0,
        provider_micros_accepted: 0,
      }))),
      ...(await p7Stats(db).catch(() => ({
        audit_epochs: 0, audit_receipts: 0, refunds_total_pi: 0,
        earnings_held_pi: 0, abuse_reports_open: 0, payouts_needs_reconcile: 0,
      }))),
    };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

// إحصاءات P6 الحقيقية؛ قبل الترحيل أصفار صادقة من المستدعي
export async function p6Stats(db: Pool) {
  const row = await db.query<Record<string, string>>(
    `select
       (select count(*) from failover_events)::text as failover_events,
       (select coalesce(sum(price), 0) from jobs
         where billed_from_balance)::text as compute_billed_pi,
       (select coalesce(sum(refund_pi), 0) from jobs)::text as compute_refunded_pi,
       (select count(*) from results
         where provider_id is not null and verdict = 'accepted')::text
         as provider_micros_accepted`,
  );
  return Object.fromEntries(
    Object.entries(row.rows[0]).map(([key, value]) => [key, Number(value)]),
  );
}
