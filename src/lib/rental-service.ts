// خدمة كراء السيرفرات اللامركزية: عقد متاحة حقيقية وجلسات محجوزة الدفع وتسوية أوتوماتيكية

import type { Pool, PoolClient } from "pg";
import { autoPayout } from "./a2u";
import { logFailover } from "./failover-log";
import { NODE_TTL_SECONDS } from "./compute-logic";
import { getServerConfig, RENTAL_PURPOSE } from "./config";
import {
  floor7,
  isValidRentalDuration,
  nodeScore,
  rentalSettlement,
  suggestedPricePerMinute,
  type NodeCapabilities,
  type NodePerformance,
} from "./rental-logic";

// غياب ترحيل المرحلة الثالثة حالة صادقة لا تكسر بقية التطبيق
export function isPhase3Missing(error: unknown): boolean {
  const code =
    error && typeof error === "object" && "code" in error
      ? String((error as { code?: unknown }).code)
      : "";
  return code === "42P01" || code === "42703";
}

interface AvailableNodeRow {
  node_id: string;
  worker_uid: string;
  username: string | null;
  label: string;
  cpu_cores: number | null;
  device_memory_gb: string | null;
  connection_type: string | null;
  downlink_mbps: string | null;
  rtt_ms: number | null;
  platform: string | null;
  session_uptime_seconds: number;
  disconnects: number;
  tasks_done: number;
  tasks_failed: number;
  reputation: string;
  avg_exec_ms: string | null;
  last_seen_at: string;
}

function toCapabilities(row: AvailableNodeRow): NodeCapabilities {
  return {
    cpuCores: row.cpu_cores,
    deviceMemoryGb:
      row.device_memory_gb === null ? null : Number(row.device_memory_gb),
    connectionType: row.connection_type,
    downlinkMbps:
      row.downlink_mbps === null ? null : Number(row.downlink_mbps),
    rttMs: row.rtt_ms,
    platform: row.platform,
    sessionUptimeSeconds: row.session_uptime_seconds ?? 0,
  };
}

function toPerformance(row: AvailableNodeRow): NodePerformance {
  return {
    reputation: Number(row.reputation),
    tasksDone: row.tasks_done,
    tasksFailed: row.tasks_failed,
    avgExecMs: row.avg_exec_ms === null ? null : Number(row.avg_exec_ms),
    disconnects: row.disconnects ?? 0,
  };
}

// العقد المتاحة الآن فعلًا: نبض حديث، ليست الطالب، وليست في جلسة كراء نشطة
export async function listAvailableNodes(db: Pool, requesterUid: string) {
  const rows = await db.query<AvailableNodeRow>(
    `select n.id as node_id, n.pi_uid as worker_uid, u.username, n.label,
            n.cpu_cores, n.device_memory_gb, n.connection_type, n.downlink_mbps,
            n.rtt_ms, n.platform, n.session_uptime_seconds, n.disconnects,
            n.tasks_done, n.tasks_failed, u.reputation, n.last_seen_at,
            (select avg(extract(epoch from (a.submitted_at - a.leased_at)) * 1000)
             from assignments a join results r on r.assignment_id = a.id
             where a.worker_uid = n.pi_uid and r.verdict = 'accepted'
               and a.submitted_at is not null) as avg_exec_ms
     from nodes n join users u on u.pi_uid = n.pi_uid
     where n.status = 'online'
       and n.last_seen_at > now() - ($1 || ' seconds')::interval
       and n.pi_uid <> $2
       and not exists (
         select 1 from rental_sessions s
         where s.worker_uid = n.pi_uid and s.status = 'active'
       )
     order by n.last_seen_at desc limit 50`,
    [String(NODE_TTL_SECONDS), requesterUid],
  );
  return rows.rows
    .map((row) => {
      const capabilities = toCapabilities(row);
      const performance = toPerformance(row);
      const pricePerMinute = suggestedPricePerMinute(capabilities, performance);
      return {
        nodeId: row.node_id,
        workerUid: row.worker_uid,
        username: row.username,
        label: row.label,
        capabilities,
        performance,
        pricePerMinute,
        score: nodeScore(capabilities, performance, pricePerMinute),
        lastSeenAt: row.last_seen_at,
      };
    })
    .sort((a, b) => b.score - a.score);
}

async function rentalEvent(
  client: PoolClient,
  rentalId: string,
  eventType: string,
  detail: Record<string, unknown> = {},
): Promise<void> {
  await client
    .query(
      `insert into rental_events (rental_id, event_type, detail) values ($1, $2, $3::jsonb)`,
      [rentalId, eventType, JSON.stringify(detail)],
    )
    .catch(() => undefined);
}

// إنشاء جلسة كراء بانتظار دفع U2A المحجوز؛ اختيار يدوي لعقدة أو تلقائي من الشبكة
export async function createRental(
  db: Pool,
  requesterUid: string,
  input: { nodeId?: unknown; durationMinutes?: unknown },
): Promise<
  | {
      rentalId: string;
      totalPrice: number;
      pricePerMinute: number;
      durationMinutes: number;
      workerUsername: string | null;
      purpose: string;
    }
  | { error: string }
> {
  if (!isValidRentalDuration(input.durationMinutes)) {
    return { error: "invalid_duration" };
  }
  const duration = input.durationMinutes;
  await settleRentals(db).catch(() => undefined);
  const available = await listAvailableNodes(db, requesterUid);
  const chosen =
    typeof input.nodeId === "string" && input.nodeId !== ""
      ? available.find((n) => n.nodeId === input.nodeId)
      : available[0];
  if (!chosen) return { error: "no_available_node" };
  const totalPrice = floor7(chosen.pricePerMinute * duration);
  if (totalPrice <= 0) return { error: "invalid_price" };
  const client = await db.connect();
  try {
    await client.query("begin");
    const inserted = await client.query<{ id: string }>(
      `insert into rental_sessions
         (requester_uid, worker_uid, node_id, duration_minutes,
          price_per_minute, total_price, specs_snapshot)
       values ($1, $2, $3, $4, $5, $6, $7::jsonb) returning id`,
      [
        requesterUid,
        chosen.workerUid,
        chosen.nodeId,
        duration,
        chosen.pricePerMinute,
        totalPrice,
        JSON.stringify({
          capabilities: chosen.capabilities,
          performance: chosen.performance,
        }),
      ],
    );
    await rentalEvent(client, inserted.rows[0].id, "created", {
      autoSelected: !(typeof input.nodeId === "string" && input.nodeId !== ""),
    });
    await client.query("commit");
    return {
      rentalId: inserted.rows[0].id,
      totalPrice,
      pricePerMinute: chosen.pricePerMinute,
      durationMinutes: duration,
      workerUsername: chosen.username,
      purpose: RENTAL_PURPOSE,
    };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

// تفعيل جلسة بعد اكتمال دفعها المحجوز إن بقيت العقدة متاحة، وإلا استرداد كامل
export async function activateRental(
  db: Pool,
  rentalId: string,
  paymentId: string,
): Promise<string> {
  const client = await db.connect();
  try {
    await client.query("begin");
    const row = await client.query<{
      status: string;
      worker_uid: string;
      requester_uid: string;
      duration_minutes: number;
      price_per_minute: string;
      node_online: boolean;
      busy: boolean;
    }>(
      `select s.status, s.worker_uid, s.requester_uid, s.duration_minutes,
              s.price_per_minute,
              exists (
                select 1 from nodes n where n.pi_uid = s.worker_uid
                  and n.status = 'online'
                  and n.last_seen_at > now() - ($2 || ' seconds')::interval
              ) as node_online,
              exists (
                select 1 from rental_sessions a
                where a.worker_uid = s.worker_uid and a.status = 'active' and a.id <> s.id
              ) as busy
       from rental_sessions s where s.id = $1 for update of s`,
      [rentalId, String(NODE_TTL_SECONDS)],
    );
    if (row.rows.length === 0) {
      await client.query("rollback");
      return "not_found";
    }
    const session = row.rows[0];
    if (session.status !== "pending_payment") {
      await client.query("commit");
      return session.status;
    }
    if (!session.node_online || session.busy) {
      // إعادة توظيف أوتوماتيكية: عقدة متاحة أخرى بسعر لا يتجاوز المحجوز
      const alternatives = await listAvailableNodes(db, session.requester_uid)
        .catch(() => []);
      const replacement = alternatives.find(
        (node) =>
          node.workerUid !== session.worker_uid &&
          node.pricePerMinute <= Number(session.price_per_minute),
      );
      if (replacement) {
        await client.query(
          `update rental_sessions set worker_uid = $2, node_id = $3,
             specs_snapshot = $4::jsonb, updated_at = now()
           where id = $1 and status = 'pending_payment'`,
          [
            rentalId,
            replacement.workerUid,
            replacement.nodeId,
            JSON.stringify({
              capabilities: replacement.capabilities,
              performance: replacement.performance,
              reassignedFrom: session.worker_uid,
            }),
          ],
        );
        await rentalEvent(client, rentalId, "reassigned", {
          toWorkerUid: replacement.workerUid,
        });
        await logFailover(client, "rentals", rentalId, "activation_reassigned", {
          fromWorkerUid: session.worker_uid,
          toWorkerUid: replacement.workerUid,
        });
        // تفعيل فوري على العقدة البديلة بنفس الدفع المحجوز
        await client.query(
          `update rental_sessions set status = 'active', escrow_status = 'held',
             payment_id = $2, started_at = now(),
             ends_at = now() + (duration_minutes || ' minutes')::interval,
             last_heartbeat_at = now(), heartbeats = 1, updated_at = now()
           where id = $1`,
          [rentalId, paymentId],
        );
        await rentalEvent(client, rentalId, "activated");
        await client.query("commit");
        return "active";
      }
      await client.query(
        `update rental_sessions set status = 'failed', escrow_status = 'held',
           payment_id = $2, failure_reason = 'node_unavailable_at_activation',
           updated_at = now() where id = $1`,
        [rentalId, paymentId],
      );
      await rentalEvent(client, rentalId, "activation_failed");
      await logFailover(client, "rentals", rentalId, "activation_node_unavailable", {});
      await client.query("commit");
      await settleRentals(db).catch(() => undefined);
      return "failed";
    }
    await client.query(
      `update rental_sessions set status = 'active', escrow_status = 'held',
         payment_id = $2, started_at = now(),
         ends_at = now() + (duration_minutes || ' minutes')::interval,
         last_heartbeat_at = now(), heartbeats = 1, updated_at = now()
       where id = $1`,
      [rentalId, paymentId],
    );
    await rentalEvent(client, rentalId, "activated");
    await client.query("commit");
    return "active";
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

// نبض عامل أثناء جلسة نشطة: إثبات تنفيذ حي يحدّث الجلسة والقطع الموثقة خلالها
export async function rentalHeartbeat(db: Pool, workerUid: string): Promise<void> {
  await db
    .query(
      `update rental_sessions s set
         heartbeats = s.heartbeats + 1,
         last_heartbeat_at = now(),
         verified_chunks = (
           select count(*) from results r
           where r.worker_uid = s.worker_uid and r.verdict = 'accepted'
             and r.created_at >= s.started_at
         ),
         updated_at = now()
       where s.worker_uid = $1 and s.status = 'active'`,
      [workerUid],
    )
    .catch(() => undefined);
}

interface SettleRow {
  id: string;
  requester_uid: string;
  worker_uid: string;
  status: string;
  total_price: string;
  duration_minutes: number;
  heartbeats: number;
  started_at: string | null;
  ends_at: string | null;
  last_heartbeat_at: string | null;
  failure_reason: string | null;
}

// تحويل A2U مباشر لاسترداد الطالب عبر pi-backend، والبذرة من البيئة فقط
async function refundToRequester(
  db: Pool,
  requesterUid: string,
  amount: number,
  rentalId: string,
): Promise<boolean> {
  if (amount <= 0) return true;
  const config = getServerConfig();
  if (!config.appWalletSeed || !config.piApiKey) {
    // بلا بذرة يُحفظ الاسترداد رصيدًا قابلًا للصرف لاحقًا دون تزييف تحويل
    await db.query(
      `update users set pending_balance = pending_balance + $2, updated_at = now()
       where pi_uid = $1`,
      [requesterUid, amount],
    );
    return false;
  }
  try {
    const PiNetwork = (await import("pi-backend")).default;
    const pi = new PiNetwork(config.piApiKey, config.appWalletSeed);
    const paymentId = await pi.createPayment({
      amount,
      memo: "linko rental refund",
      metadata: { purpose: "linko_rental_refund", rentalId },
      uid: requesterUid,
    });
    const txid = await pi.submitPayment(paymentId);
    await pi.completePayment(paymentId, txid);
    await db.query(
      `insert into payouts (pi_uid, amount, status, pi_payment_id, txid, completed_at)
       values ($1, $2, 'completed', $3, $4, now())`,
      [requesterUid, amount, paymentId, txid],
    );
    return true;
  } catch {
    await db.query(
      `update users set pending_balance = pending_balance + $2, updated_at = now()
       where pi_uid = $1`,
      [requesterUid, amount],
    );
    return false;
  }
}

// تسوية أوتوماتيكية: تحرير للعامل بإثبات النبض، استرداد للطالب عند موت العقدة
export async function settleRentals(db: Pool): Promise<number> {
  let rows: SettleRow[];
  try {
    const result = await db.query<SettleRow>(
      `select id, requester_uid, worker_uid, status, total_price, duration_minutes,
              heartbeats, started_at, ends_at, last_heartbeat_at, failure_reason
       from rental_sessions
       where status = 'active' or (status = 'failed' and escrow_status = 'held')
       order by created_at limit 50`,
    );
    rows = result.rows;
  } catch (error) {
    if (isPhase3Missing(error)) return 0;
    throw error;
  }
  let settled = 0;
  for (const row of rows) {
    const totalPrice = Number(row.total_price);
    const decision =
      row.status === "failed"
        ? {
            action: "refund" as const,
            refundAmount: totalPrice,
            reason: row.failure_reason ?? "activation_failed",
          }
        : rentalSettlement({
            totalPrice,
            durationMinutes: row.duration_minutes,
            heartbeats: row.heartbeats,
            startedAt: row.started_at,
            endsAt: row.ends_at,
            lastHeartbeatAt: row.last_heartbeat_at,
          });
    if (decision.action === "wait") continue;

    const workerAmount =
      decision.action === "release" || decision.action === "partial"
        ? decision.workerAmount
        : 0;
    const refundAmount =
      decision.action === "refund" || decision.action === "partial"
        ? decision.refundAmount
        : 0;
    const client = await db.connect();
    try {
      await client.query("begin");
      // قفل الجلسة وحسمها مرة واحدة فقط حتى مع تسويات متزامنة
      const locked = await client.query<{ status: string; escrow_status: string }>(
        `select status, escrow_status from rental_sessions where id = $1 for update`,
        [row.id],
      );
      const current = locked.rows[0];
      if (
        !current ||
        current.escrow_status !== "held" ||
        (current.status !== "active" && current.status !== "failed")
      ) {
        await client.query("rollback");
        continue;
      }
      const finalStatus =
        decision.action === "release"
          ? "completed"
          : decision.action === "partial"
            ? "completed"
            : "failed";
      const escrow =
        decision.action === "release"
          ? "released"
          : decision.action === "partial"
            ? "partial"
            : "refunded";
      await client.query(
        `update rental_sessions set status = $2, escrow_status = $3,
           worker_amount = $4, refund_amount = $5, settled_at = now(),
           failure_reason = coalesce(failure_reason, $6), updated_at = now()
         where id = $1`,
        [
          row.id,
          finalStatus,
          escrow,
          workerAmount,
          refundAmount,
          decision.action === "refund" ? decision.reason : null,
        ],
      );
      if (workerAmount > 0) {
        await client.query(
          `update users set pending_balance = pending_balance + $2,
             total_earned = total_earned + $2,
             reputation = least(200, reputation + 1), updated_at = now()
           where pi_uid = $1`,
          [row.worker_uid, workerAmount],
        );
      }
      if (decision.action === "refund") {
        await client.query(
          `update users set reputation = greatest(0, reputation - 5), updated_at = now()
           where pi_uid = $1`,
          [row.worker_uid],
        );
        await client.query(
          `update nodes set disconnects = disconnects + 1 where pi_uid = $1`,
          [row.worker_uid],
        ).catch(() => undefined);
      }
      await rentalEvent(client, row.id, `settled_${decision.action}`, {
        workerAmount,
        refundAmount,
      });
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    settled += 1;
    if (decision.action === "refund" || decision.action === "partial") {
      await logFailover(db, "rentals", row.id, `settled_${decision.action}`, {
        refundPi: refundAmount,
        workerPi: workerAmount,
      });
    }
    // صرف أوتوماتيكي للعامل واسترداد أوتوماتيكي للطالب دون أي زر
    if (workerAmount > 0) await autoPayout(db, row.worker_uid);
    if (refundAmount > 0) {
      await refundToRequester(db, row.requester_uid, refundAmount, row.id);
    }
  }
  return settled;
}

// إلغاء جلسة قبل الدفع، أو إنهاء مبكر لجلسة نشطة بتسوية نسبية فورية
export async function cancelRental(
  db: Pool,
  requesterUid: string,
  rentalId: string,
): Promise<{ status: string } | { error: string }> {
  const row = await db.query<{ status: string }>(
    `select status from rental_sessions where id = $1 and requester_uid = $2`,
    [rentalId, requesterUid],
  );
  if (row.rows.length === 0) return { error: "rental_not_found" };
  if (row.rows[0].status === "pending_payment") {
    await db.query(
      `update rental_sessions set status = 'cancelled', updated_at = now()
       where id = $1 and status = 'pending_payment'`,
      [rentalId],
    );
    return { status: "cancelled" };
  }
  if (row.rows[0].status === "active") {
    // إنهاء مبكر: تُغلق نافذة الجلسة الآن فتسوّيها آلية النبضات نسبيًا
    await db.query(
      `update rental_sessions set ends_at = now(), updated_at = now()
       where id = $1 and status = 'active'`,
      [rentalId],
    );
    await settleRentals(db);
    const after = await db.query<{ status: string }>(
      `select status from rental_sessions where id = $1`,
      [rentalId],
    );
    return { status: after.rows[0]?.status ?? "completed" };
  }
  return { status: row.rows[0].status };
}

// جلساتي كطالب أو عامل من قاعدة البيانات الحية
export async function listMyRentals(db: Pool, uid: string) {
  await settleRentals(db).catch(() => undefined);
  const rows = await db.query(
    `select s.id, s.status, s.escrow_status, s.duration_minutes, s.price_per_minute,
            s.total_price, s.worker_amount, s.refund_amount, s.heartbeats,
            s.verified_chunks, s.specs_snapshot, s.started_at, s.ends_at, s.created_at,
            s.requester_uid, s.worker_uid,
            ru.username as requester_username, wu.username as worker_username
     from rental_sessions s
     join users ru on ru.pi_uid = s.requester_uid
     join users wu on wu.pi_uid = s.worker_uid
     where s.requester_uid = $1 or s.worker_uid = $1
     order by s.created_at desc limit 20`,
    [uid],
  );
  return rows.rows.map((row) => ({
    ...row,
    price_per_minute: Number(row.price_per_minute),
    total_price: Number(row.total_price),
    worker_amount: Number(row.worker_amount),
    refund_amount: Number(row.refund_amount),
    role: row.requester_uid === uid ? "requester" : "worker",
  }));
}
