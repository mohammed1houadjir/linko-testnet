"use client";

// واجهة linko الكاملة: مصادقة Pi وطالب حوسبة وعامل ولوحة شبكة حقيقية

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { Language } from "@/lib/i18n";
import { executeAssignment, type WorkerAssignment } from "@/lib/worker-exec";
import type { PiPaymentDtoClient } from "@/types/pi";

interface PublicConfig {
  sandbox: boolean;
  amount: number;
  purpose: string;
  configured: boolean;
}

interface Job {
  id: string;
  task_type: string;
  status: string;
  price: number;
  result: unknown;
  created_at: string;
}

interface Profile {
  username: string | null;
  reputation: number;
  pendingBalance: number;
  totalEarned: number;
  tasksDone: number;
  tasksFailed: number;
}

// نصوص الواجهة بالعربية افتراضيًا مع إنجليزية
const ui = {
  ar: {
    subtitle: "Decentralized AI Compute Mesh",
    phase: "المرحلة 2: حوسبة موزعة موثقة ببصمات SHA-256 ومدفوعة بـ Pi",
    outside: "افتح التطبيق داخل Pi Browser للمصادقة والدفع والعمل.",
    authenticate: "المصادقة عبر Pi",
    authenticating: "جارٍ المصادقة…",
    verified: "تم التحقق خادميًا باسم",
    network: "الشبكة",
    catNetwork: "حالة الشبكة الحية",
    catTasks: "تصنيف المهام",
    catNode: "حالة عقدتي",
    catEarnings: "مستحقاتي وسمعتي",
    catMyJobs: "مهامي ونتائجها",
    liveNode: "عقدتي متاحة الآن وتعمل أوتوماتيكيًا",
    deadNode: "عقدتي غير متاحة حاليًا",
    requester: "طالب حوسبة",
    worker: "عامل",
    jobs: "مهام",
    running: "جارية",
    completed: "مكتملة",
    micros: "قطع موثقة",
    nodes: "عقد متاحة الآن",
    users: "مستخدمون",
    paidOut: "دُفع للعمال Pi",
    pending: "مستحقات معلقة Pi",
    taskType: "نوع المهمة",
    wordCount: "عد كلمات نص",
    shaLines: "SHA-256 لأسطر نصية",
    imageResize: "تغيير حجم صورة",
    textPlaceholder: "الصق النص هنا…",
    targetWidth: "العرض المستهدف بالبكسل",
    createPay: "إنشاء المهمة والدفع بـ Pi",
    myJobs: "مهامي",
    noJobs: "لا مهام بعد. الأصفار والفراغ هنا حقيقية من قاعدة البيانات.",
    startWorker: "بدء العمل كعقدة",
    stopWorker: "إيقاف العقدة",
    workerIdle: "العقدة متوقفة",
    workerWaiting: "بانتظار قطعة عمل…",
    workerBusy: "جارٍ تنفيذ قطعة في Web Worker…",
    reputation: "السمعة",
    balance: "مستحقاتي Pi",
    earned: "مجموع ما كسبته Pi",
    done: "قطع موثقة لي",
    payout: "طلب صرف المستحقات A2U",
    payoutNote: "كل شيء أوتوماتيكي: المصادقة والعقدة والصرف عند بلوغ الحد الأدنى، دون أي أزرار.",
    autoAuth: "جارٍ المصادقة أوتوماتيكيًا…",
    autoNode: "العقدة تعمل أوتوماتيكيًا وتنتظر قطع عمل من الشبكة.",
    payoutDone: "تم صرف مستحقاتك أوتوماتيكيًا إلى محفظتك.",
    payoutPending: "مستحقاتك محفوظة وستُصرف أوتوماتيكيًا عند بلوغ الحد الأدنى.",
    payoutBelowMin: "لا مستحقات قابلة للصرف بعد؛ الصرف أوتوماتيكي عند بلوغ الحد الأدنى.",
    jobCreated: "أُنشئت المهمة ودُفعت، وستنفذها العقد المتاحة أوتوماتيكيًا.",
    error: "حدث خطأ",
    price: "سعر المهمة",
    result: "النتيجة",
  },
  en: {
    subtitle: "Decentralized AI Compute Mesh",
    phase: "Phase 2: verified distributed compute with SHA-256 fingerprints, paid in Pi",
    outside: "Open the app inside Pi Browser to authenticate, pay, and work.",
    authenticate: "Authenticate with Pi",
    authenticating: "Authenticating…",
    verified: "Server-verified as",
    network: "Network",
    catNetwork: "Live network status",
    catTasks: "Task categories",
    catNode: "My node status",
    catEarnings: "My earnings and reputation",
    catMyJobs: "My jobs and results",
    liveNode: "My node is available now and working automatically",
    deadNode: "My node is not available right now",
    requester: "Requester",
    worker: "Worker",
    jobs: "Jobs",
    running: "Running",
    completed: "Completed",
    micros: "Verified chunks",
    nodes: "Available nodes now",
    users: "Users",
    paidOut: "Paid to workers (Pi)",
    pending: "Pending earnings (Pi)",
    taskType: "Task type",
    wordCount: "Count words in text",
    shaLines: "SHA-256 of text lines",
    imageResize: "Resize an image",
    textPlaceholder: "Paste text here…",
    targetWidth: "Target width in pixels",
    createPay: "Create job and pay with Pi",
    myJobs: "My jobs",
    noJobs: "No jobs yet. Empty states here are real database values.",
    startWorker: "Start working as a node",
    stopWorker: "Stop node",
    workerIdle: "Node stopped",
    workerWaiting: "Waiting for a work chunk…",
    workerBusy: "Executing a chunk in a Web Worker…",
    reputation: "Reputation",
    balance: "My pending Pi",
    earned: "Total earned Pi",
    done: "My verified chunks",
    payout: "Request A2U payout",
    payoutNote: "Everything is automatic: authentication, node work, and payout at the minimum, with no buttons needed.",
    autoAuth: "Authenticating automatically…",
    autoNode: "Your node runs automatically and waits for work chunks.",
    payoutDone: "Your earnings were paid automatically to your wallet.",
    payoutPending: "Your earnings are saved and will be paid automatically at the minimum.",
    payoutBelowMin: "No payable earnings yet; payout is automatic at the minimum.",
    jobCreated: "Job created and paid; available nodes will execute it automatically.",
    error: "Error",
    price: "Job price",
    result: "Result",
  },
} as const;

// طلب JSON إلى خادمنا مع رمز الوصول في الذاكرة فقط
async function api(
  path: string,
  token: string | null,
  body?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const response = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(typeof data.error === "string" ? data.error : `http_${response.status}`);
  }
  return data;
}

export default function LinkoApp() {
  const [language, setLanguage] = useState<Language>("ar");
  const t = ui[language];
  const [tab, setTab] = useState<"network" | "requester" | "worker">("network");
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const inPiBrowser = useSyncExternalStore<boolean | null>(
    () => () => undefined,
    () => /PiBrowser/i.test(navigator.userAgent),
    () => null,
  );
  const [sdkReady, setSdkReady] = useState(false);
  const [username, setUsername] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [stats, setStats] = useState<Record<string, number> | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [jobPrice, setJobPrice] = useState<number | null>(null);
  const [taskType, setTaskType] = useState("word_count");
  const [text, setText] = useState("");
  const [imageDataUrl, setImageDataUrl] = useState("");
  const [targetWidth, setTargetWidth] = useState(256);
  const [working, setWorking] = useState(false);
  const [workerState, setWorkerState] = useState<"idle" | "waiting" | "busy">("idle");
  const tokenRef = useRef<string | null>(null);
  const workingRef = useRef(false);
  const autoAuthRef = useRef(false);
  const autoNodeRef = useRef(false);

  useEffect(() => {
    document.documentElement.lang = language;
    document.documentElement.dir = language === "ar" ? "rtl" : "ltr";
  }, [language]);

  useEffect(() => {
    fetch("/api/config")
      .then(async (r) => (await r.json()) as PublicConfig)
      .then(setConfig)
      .catch(() => setError("config_failed"));
    let attempts = 0;
    const timer = window.setInterval(() => {
      attempts += 1;
      if (window.Pi) {
        window.clearInterval(timer);
        setSdkReady(true);
      } else if (attempts >= 50) window.clearInterval(timer);
    }, 100);
    return () => window.clearInterval(timer);
  }, []);

  // تحديث دوري قصير للوحة والمهام والملف من قاعدة البيانات
  const refresh = useCallback(async () => {
    try {
      const network = await api("/api/network", null);
      setStats(network.stats as Record<string, number>);
    } catch {
      setStats(null);
    }
    if (tokenRef.current) {
      try {
        const [jobsData, me] = await Promise.all([
          api("/api/jobs", tokenRef.current),
          api("/api/me", tokenRef.current),
        ]);
        setJobs(jobsData.jobs as Job[]);
        setProfile(me.profile as Profile);
        setJobPrice(me.jobPrice as number);
      } catch {
        // تبقى القيم السابقة حتى ينجح التحديث التالي
      }
    }
  }, []);

  useEffect(() => {
    const first = window.setTimeout(() => void refresh(), 0);
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [refresh]);

  const handleIncomplete = useCallback(async (payment: PiPaymentDtoClient) => {
    try {
      await api("/api/payments/incomplete", null, {
        paymentId: payment.identifier,
        txid: payment.transaction?.txid ?? null,
      });
    } catch {
      // تسوية الدفع الناقص تُعاد محاولتها عند المصادقة التالية
    }
  }, []);

  const authenticate = useCallback(async () => {
    if (!window.Pi) return;
    setBusy("auth");
    setError(null);
    try {
      await (window as unknown as { __piInit?: Promise<void> }).__piInit;
      const auth = await window.Pi.authenticate(
        ["username", "payments", "wallet_address"],
        (payment) => void handleIncomplete(payment),
      );
      tokenRef.current = auth.accessToken;
      const verified = await api("/api/auth/verify", null, {
        accessToken: auth.accessToken,
      });
      const user = verified.user as { username?: string | null };
      setUsername(user.username ?? auth.user.username);
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "auth_failed");
    } finally {
      setBusy(null);
    }
  }, [handleIncomplete, refresh]);

  // مصادقة أوتوماتيكية فور فتح التطبيق داخل Pi Browser
  useEffect(() => {
    if (sdkReady && inPiBrowser === true && !username && !autoAuthRef.current) {
      autoAuthRef.current = true;
      void authenticate();
    }
  }, [sdkReady, inPiBrowser, username, authenticate]);

  // إنشاء مهمة ثم دفع U2A مرتبط بها عبر Pi
  async function createAndPay() {
    if (!window.Pi || !tokenRef.current) return;
    setBusy("job");
    setError(null);
    setMessage(null);
    try {
      const input =
        taskType === "image_resize"
          ? { imageDataUrl, targetWidth }
          : { text };
      const created = await api("/api/jobs", tokenRef.current, { taskType, input });
      const jobId = created.jobId as string;
      const price = created.price as number;
      const purpose = created.purpose as string;
      const token = tokenRef.current;
      window.Pi.createPayment(
        {
          amount: price,
          memo: "linko compute job",
          metadata: { purpose, jobId },
        },
        {
          onReadyForServerApproval: (paymentId) => {
            void api(`/api/jobs/${jobId}/pay`, token, {
              action: "approve",
              paymentId,
            }).catch((e: Error) => setError(e.message));
          },
          onReadyForServerCompletion: (paymentId, txid) => {
            void api(`/api/jobs/${jobId}/pay`, token, {
              action: "complete",
              paymentId,
              txid,
            })
              .then(() => {
                setMessage(ui[language].jobCreated);
                setBusy(null);
                void refresh();
              })
              .catch((e: Error) => {
                setError(e.message);
                setBusy(null);
              });
          },
          onCancel: () => setBusy(null),
          onError: (paymentError) => {
            setError(paymentError.message || "payment_error");
            setBusy(null);
          },
        },
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "job_failed");
      setBusy(null);
    }
  }

  // حلقة العامل: استلام قطعة وتنفيذها في Web Worker وتسليم بصمتها
  const workerLoop = useCallback(async () => {
    while (workingRef.current && tokenRef.current) {
      try {
        const claimed = await api("/api/worker", tokenRef.current, {
          action: "claim",
        });
        const assignment = claimed.assignment as WorkerAssignment | null;
        if (!assignment) {
          setWorkerState("waiting");
          await new Promise((r) => setTimeout(r, 4000));
          continue;
        }
        setWorkerState("busy");
        const outcome = await executeAssignment(assignment);
        await api("/api/worker", tokenRef.current, {
          action: "submit",
          assignmentId: assignment.assignmentId,
          result: outcome.result,
          resultHash: outcome.resultHash,
        });
        void refresh();
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : "worker_failed");
        await new Promise((r) => setTimeout(r, 4000));
      }
    }
    setWorkerState("idle");
  }, [refresh]);

  const startWorker = useCallback(async () => {
    if (!tokenRef.current || workingRef.current) return;
    try {
      await api("/api/worker", tokenRef.current, {
        action: "register",
        label: "pi-browser-node",
      });
      workingRef.current = true;
      setWorking(true);
      void workerLoop();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "register_failed");
    }
  }, [workerLoop]);

  // العقدة تبدأ أوتوماتيكيًا بعد المصادقة؛ الإيقاف اختياري فقط
  useEffect(() => {
    if (username && !autoNodeRef.current) {
      autoNodeRef.current = true;
      void startWorker();
    }
  }, [username, startWorker]);

  // نبض كل 10 ثوانٍ أثناء العمل: الشبكة تحدد توفر العقدة من نبضها،
  // فإذا أُغلق التطبيق صمتت العقدة وخرجت من المتاحة تلقائيًا بعد 30 ثانية
  useEffect(() => {
    if (!working) return;
    const beat = () => {
      if (tokenRef.current) {
        void api("/api/worker", tokenRef.current, { action: "heartbeat" }).catch(
          () => undefined,
        );
      }
    };
    beat();
    const timer = window.setInterval(beat, 10_000);
    return () => window.clearInterval(timer);
  }, [working]);

  async function toggleWorker() {
    if (working) {
      workingRef.current = false;
      setWorking(false);
      // إبلاغ الشبكة فورًا فتخرج العقدة من المتاحة وتعود قطعها لغيرها
      if (tokenRef.current) {
        void api("/api/worker", tokenRef.current, { action: "stop" }).catch(
          () => undefined,
        );
      }
      return;
    }
    setError(null);
    await startWorker();
  }

  async function payout() {
    if (!tokenRef.current) return;
    setBusy("payout");
    setError(null);
    try {
      const outcome = await api("/api/payout", tokenRef.current, {});
      const payout = outcome.payout as { status?: string } | undefined;
      setMessage(
        payout?.status === "completed"
          ? t.payoutDone
          : payout?.status === "below_minimum"
            ? t.payoutBelowMin
            : t.payoutPending,
      );
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "payout_failed");
    } finally {
      setBusy(null);
    }
  }

  function onImageFile(file: File | undefined) {
    if (!file) return;
    if (file.size > 1_400_000) {
      setError("image_too_large");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setImageDataUrl(String(reader.result ?? ""));
    reader.readAsDataURL(file);
  }

  const statCards: Array<[string, number | null]> = [
    [t.jobs, stats?.jobs_total ?? null],
    [t.running, stats?.jobs_running ?? null],
    [t.completed, stats?.jobs_completed ?? null],
    [t.micros, stats?.micros_accepted ?? null],
    [t.nodes, stats?.nodes_online ?? null],
    [t.users, stats?.users_total ?? null],
    [t.paidOut, stats?.paid_out ?? null],
    [t.pending, stats?.pending_total ?? null],
  ];

  return (
    <main className="shell">
      <section className="card" aria-labelledby="app-title">
        <div className="topRow">
          <div>
            <h1 id="app-title">linko</h1>
            <p className="subtitle">{t.subtitle}</p>
          </div>
          <button
            type="button"
            className="langButton"
            onClick={() => setLanguage(language === "ar" ? "en" : "ar")}
          >
            {language === "ar" ? "English" : "العربية"}
          </button>
        </div>
        <p className="phase">{t.phase}</p>

        <div className="statusBox" role="status" aria-live="polite">
          {inPiBrowser === false && <p className="warn">{t.outside}</p>}
          {username ? (
            <p>
              {t.verified}: <strong dir="ltr">@{username}</strong>
            </p>
          ) : (
            <button
              type="button"
              className="primary"
              disabled={!sdkReady || inPiBrowser !== true || busy !== null}
              onClick={() => void authenticate()}
            >
              {busy === "auth" ? t.autoAuth : t.authenticate}
            </button>
          )}
          {message && <p dir="ltr">{message}</p>}
          {error && (
            <p className="error" role="alert">
              {t.error}: <span dir="ltr">{error}</span>
            </p>
          )}
        </div>

        <nav className="tabs" aria-label="linko">
          {(
            [
              ["network", t.network],
              ["requester", t.requester],
              ["worker", t.worker],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={tab === key ? "tab active" : "tab"}
              onClick={() => setTab(key)}
            >
              {label}
            </button>
          ))}
        </nav>

        {tab === "network" && (
          <div className="panel"><h2 className="sectionTitle">{t.catNetwork}</h2><div className="statsGrid">
            {statCards.map(([label, value]) => (
              <div key={label} className="statCard">
                <strong dir="ltr">{value ?? "…"}</strong>
                <span>{label}</span>
              </div>
            ))}
          </div></div>
        )}

        {tab === "requester" && (
          <div className="panel">
            <h2 className="sectionTitle">{t.catTasks}</h2>
            <div className="chips" role="radiogroup" aria-label={t.taskType}>
              {([
                ["word_count", t.wordCount],
                ["sha256_lines", t.shaLines],
                ["image_resize", t.imageResize],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="radio"
                  aria-checked={taskType === key}
                  className={taskType === key ? "chip active" : "chip"}
                  onClick={() => setTaskType(key)}
                >
                  {label}
                </button>
              ))}
            </div>
            {taskType === "image_resize" ? (
              <>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => onImageFile(e.target.files?.[0])}
                />
                <label>
                  {t.targetWidth}
                  <input
                    type="number"
                    min={16}
                    max={1024}
                    value={targetWidth}
                    onChange={(e) => setTargetWidth(Number(e.target.value))}
                  />
                </label>
              </>
            ) : (
              <textarea
                rows={6}
                maxLength={100_000}
                placeholder={t.textPlaceholder}
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            )}
            {jobPrice !== null && (
              <p>
                {t.price}: <strong dir="ltr">{jobPrice} Pi</strong>
              </p>
            )}
            <button
              type="button"
              className="primary accent"
              disabled={!username || busy !== null}
              onClick={() => void createAndPay()}
            >
              {t.createPay}
            </button>
            <h2 className="sectionTitle">{t.catMyJobs}</h2>
            {jobs.length === 0 ? (
              <p className="note">{t.noJobs}</p>
            ) : (
              <ul className="jobList">
                {jobs.map((job) => (
                  <li key={job.id}>
                    <span dir="ltr">{job.task_type}</span> — {job.status} —{" "}
                    <span dir="ltr">{job.price} Pi</span>
                    {job.result != null && (
                      <pre dir="ltr">{JSON.stringify(job.result, null, 2)}</pre>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {tab === "worker" && (
          <div className="panel">
            <h2 className="sectionTitle">{t.catNode}</h2>
            <p className={working ? "liveDot on" : "liveDot"}>
              {working ? t.liveNode : t.deadNode}
            </p>
            <p>{t.autoNode}</p>
            <p>
              {workerState === "busy"
                ? t.workerBusy
                : workerState === "waiting"
                  ? t.workerWaiting
                  : t.workerIdle}
            </p>
            <h2 className="sectionTitle">{t.catEarnings}</h2>
            {profile && (
              <div className="statsGrid">
                <div className="statCard">
                  <strong dir="ltr">{profile.reputation}</strong>
                  <span>{t.reputation}</span>
                </div>
                <div className="statCard">
                  <strong dir="ltr">{profile.pendingBalance}</strong>
                  <span>{t.balance}</span>
                </div>
                <div className="statCard">
                  <strong dir="ltr">{profile.totalEarned}</strong>
                  <span>{t.earned}</span>
                </div>
                <div className="statCard">
                  <strong dir="ltr">{profile.tasksDone}</strong>
                  <span>{t.done}</span>
                </div>
              </div>
            )}
            <button
              type="button"
              className="primary accent"
              disabled={!username}
              onClick={() => void toggleWorker()}
            >
              {working ? t.stopWorker : t.startWorker}
            </button>
            <button
              type="button"
              className="primary"
              disabled={!username || busy !== null}
              onClick={() => void payout()}
            >
              {t.payout}
            </button>
            <p className="note">{t.payoutNote}</p>
          </div>
        )}
        <p className="note" dir="ltr">
          {config ? (config.sandbox ? "sandbox" : "production") : ""}
        </p>
      </section>
    </main>
  );
}
