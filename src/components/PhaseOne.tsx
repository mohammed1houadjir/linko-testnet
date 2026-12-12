"use client";

// شاشة المرحلة الأولى: مصادقة Pi ودفع U2A حقيقيان دون أي بيانات وهمية

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { texts, type Language } from "@/lib/i18n";
import type { PiPaymentDtoClient } from "@/types/pi";

interface PublicConfig {
  sandbox: boolean;
  amount: number;
  purpose: string;
  configured: boolean;
}

type PaymentState =
  | "none"
  | "created"
  | "approved"
  | "completed"
  | "cancelled";

// طلب JSON إلى خادمنا مع إرجاع الخطأ بشكل واضح
async function postJson(
  path: string,
  body: Record<string, unknown>,
  accessToken?: string,
): Promise<Record<string, unknown>> {
  const response = await fetch(path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const data = (await response.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  if (!response.ok) {
    throw new Error(
      typeof data.error === "string" ? data.error : `http_${response.status}`,
    );
  }
  return data;
}

export default function PhaseOne() {
  const [language, setLanguage] = useState<Language>("ar");
  const t = texts[language];
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [configError, setConfigError] = useState(false);
  // كشف Pi Browser من وكيل المستخدم دون اختلاف ترطيب بين الخادم والعميل
  const inPiBrowser = useSyncExternalStore<boolean | null>(
    () => () => undefined,
    () => /PiBrowser/i.test(navigator.userAgent),
    () => null,
  );
  const [sdkReady, setSdkReady] = useState(false);
  const [sdkFailed, setSdkFailed] = useState(false);
  const [username, setUsername] = useState<string | null>(null);
  const [busy, setBusy] = useState<"auth" | "pay" | null>(null);
  const [paymentState, setPaymentState] = useState<PaymentState>("none");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // رمز الوصول يبقى في الذاكرة فقط ولا يُحفظ في أي تخزين متصفح
  const accessTokenRef = useRef<string | null>(null);
  const sdkInitializedRef = useRef(false);

  // تبديل اتجاه الصفحة ولغتها مع المبدل
  useEffect(() => {
    document.documentElement.lang = language;
    document.documentElement.dir = language === "ar" ? "rtl" : "ltr";
  }, [language]);

  // قراءة إعدادات الخادم العامة عند بدء الشاشة
  useEffect(() => {
    let cancelled = false;
    fetch("/api/config")
      .then(async (response) => {
        if (!response.ok) throw new Error("config_failed");
        return (await response.json()) as PublicConfig;
      })
      .then((data) => {
        if (!cancelled) setConfig(data);
      })
      .catch(() => {
        if (!cancelled) setConfigError(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // تهيئة Pi SDK المحمّل مبكرًا في رأس الصفحة مرة واحدة عند التحميل
  useEffect(() => {
    if (!config) return;
    let attempts = 0;
    const timer = window.setInterval(() => {
      attempts += 1;
      if (window.Pi) {
        window.clearInterval(timer);
        sdkInitializedRef.current = true;
        setSdkReady(true);
      } else if (attempts >= 50) {
        window.clearInterval(timer);
        setSdkFailed(true);
      }
    }, 100);
    return () => window.clearInterval(timer);
  }, [config]);

  // تسوية دفع ناقص سابق عبر الخادم دون رمز وصول
  const handleIncompletePayment = useCallback(
    async (payment: PiPaymentDtoClient) => {
      setMessage(texts[language].incompleteFound);
      try {
        const result = await postJson("/api/payments/incomplete", {
          paymentId: payment.identifier,
          txid: payment.transaction?.txid ?? null,
        });
        if (typeof result.status === "string") {
          setPaymentState(result.status as PaymentState);
        }
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : "incomplete_failed");
      }
    },
    [language],
  );

  // مصادقة Pi ثم تحقق الخادم من الرمز قبل عرض الهوية
  async function authenticate() {
    if (!window.Pi || !config) return;
    setBusy("auth");
    setError(null);
    setMessage(null);
    try {
      // انتظار اكتمال تهيئة SDK قبل المصادقة كما في تطبيق pispace العامل
      await (window as unknown as { __piInit?: Promise<void> }).__piInit;
      const auth = await window.Pi.authenticate(
        ["username", "payments", "wallet_address"],
        (payment) => {
          void handleIncompletePayment(payment);
        },
      );
      accessTokenRef.current = auth.accessToken;
      const result = await postJson("/api/auth/verify", {
        accessToken: auth.accessToken,
      });
      const user = result.user as { username?: string | null } | undefined;
      setUsername(user?.username ?? auth.user.username);
    } catch (caught) {
      accessTokenRef.current = null;
      // عرض تفاصيل الخطأ كاملة للتشخيص بدل رسالة عامة
      const detail =
        caught instanceof Error
          ? caught.message
          : typeof caught === "object" && caught !== null
            ? JSON.stringify(caught)
            : String(caught);
      setError(detail || "auth_failed");
    } finally {
      setBusy(null);
    }
  }

  // بدء دفع U2A بمبلغ الخادم وربط كل رد نداء بنقطة الخادم المناسبة
  async function pay() {
    if (!window.Pi || !config || !accessTokenRef.current) return;
    setBusy("pay");
    setError(null);
    setMessage(null);
    // طلب صلاحية الدفع عند الدفع فقط كما توصي وثائق Pi
    let accessToken = accessTokenRef.current;
    try {
      const auth = await window.Pi.authenticate(["payments"], (payment) => {
        void handleIncompletePayment(payment);
      });
      accessToken = auth.accessToken;
      accessTokenRef.current = accessToken;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "payments_auth_failed");
      setBusy(null);
      return;
    }
    setPaymentState("created");
    window.Pi.createPayment(
      {
        amount: config.amount,
        memo: "linko phase 1 test payment",
        metadata: { purpose: config.purpose },
      },
      {
        onReadyForServerApproval: (paymentId) => {
          postJson("/api/payments/approve", { paymentId }, accessToken)
            .then(() => setPaymentState("approved"))
            .catch((caught: unknown) => {
              setError(caught instanceof Error ? caught.message : "approve_failed");
              setBusy(null);
            });
        },
        onReadyForServerCompletion: (paymentId, txid) => {
          postJson("/api/payments/complete", { paymentId, txid }, accessToken)
            .then(() => {
              setPaymentState("completed");
              setBusy(null);
            })
            .catch((caught: unknown) => {
              setError(caught instanceof Error ? caught.message : "complete_failed");
              setBusy(null);
            });
        },
        onCancel: (paymentId) => {
          postJson("/api/payments/cancel", { paymentId }, accessToken)
            .catch(() => undefined)
            .finally(() => {
              setPaymentState("cancelled");
              setBusy(null);
            });
        },
        onError: (paymentError) => {
          setError(paymentError.message || "payment_error");
          setBusy(null);
        },
      },
    );
  }

  const paymentLabel =
    paymentState === "none"
      ? t.noPayment
      : paymentState === "approved"
        ? t.approved
        : paymentState === "completed"
          ? t.completed
          : paymentState === "cancelled"
            ? t.cancelled
            : t.created;

  const canAuthenticate =
    sdkReady && inPiBrowser === true && config?.configured === true && !busy;
  const canPay = canAuthenticate && username !== null && busy === null;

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
            {t.language}
          </button>
        </div>

        <p className="description">{t.description}</p>
        <p className="phase">{t.phase}</p>

        <div className="statusBox" role="status" aria-live="polite">
          {configError ? (
            <p>{t.configError}</p>
          ) : !config ? (
            <p>{t.configLoading}</p>
          ) : (
            <>
              <p>{config.sandbox ? t.sandbox : t.production}</p>
              <p>
                {t.amount}:{" "}
                <strong dir="ltr">{config.amount} Pi</strong>
              </p>
              {!config.configured && <p className="warn">{t.notConfigured}</p>}
            </>
          )}
          {inPiBrowser === false && <p className="warn">{t.outsidePi}</p>}
          {inPiBrowser === true &&
            (sdkFailed ? (
              <p className="warn">{t.sdkFailed}</p>
            ) : sdkReady ? (
              <p>{t.sdkReady}</p>
            ) : (
              <p>{t.sdkLoading}</p>
            ))}
          {username && (
            <p>
              {t.authenticatedAs}: <strong dir="ltr">@{username}</strong>
            </p>
          )}
          <p>
            {t.paymentStatus}: {paymentLabel}
          </p>
          {message && <p>{message}</p>}
          {error && (
            <p className="error" role="alert">
              {t.error}: <span dir="ltr">{error}</span>
            </p>
          )}
        </div>

        <div className="actions">
          <button
            type="button"
            className="primary"
            disabled={!canAuthenticate}
            onClick={() => void authenticate()}
          >
            {busy === "auth" ? t.authenticating : t.authenticate}
          </button>
          <button
            type="button"
            className="primary accent"
            disabled={!canPay}
            onClick={pay}
          >
            {busy === "pay" ? t.paying : t.pay}
          </button>
        </div>

        <p className="note">{t.honestNote}</p>
      </section>
    </main>
  );
}
