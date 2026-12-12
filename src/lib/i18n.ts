// نصوص الواجهة بالعربية والإنجليزية

export type Language = "ar" | "en";

export const texts = {
  ar: {
    subtitle: "Decentralized AI Compute Mesh",
    description:
      "شبكة توجيه حوسبة لامركزية على Pi Network تقسّم الأعمال الثقيلة على عقد عمال موثقة مع تسوية فورية بـ Pi.",
    phase: "المرحلة 1: مصادقة Pi ودفع U2A في sandbox فقط",
    outsidePi:
      "افتح هذا التطبيق داخل Pi Browser لإجراء المصادقة والدفع. لا تعمل هذه الخطوات في متصفح عادي.",
    sdkLoading: "جارٍ تحميل Pi SDK…",
    sdkReady: "Pi SDK جاهز داخل Pi Browser",
    sdkFailed: "تعذّر تحميل Pi SDK. تحقق من الاتصال ثم أعد المحاولة.",
    configLoading: "جارٍ قراءة إعدادات الخادم…",
    configError: "تعذّرت قراءة إعدادات الخادم.",
    notConfigured:
      "الخادم غير مهيأ بعد: أكمل متغيرات البيئة وقاعدة البيانات قبل المصادقة والدفع.",
    sandbox: "وضع sandbox (Test Pi)",
    production: "وضع الإنتاج",
    amount: "مبلغ دفع الاختبار",
    authenticate: "المصادقة عبر Pi",
    authenticating: "جارٍ المصادقة والتحقق الخادمي…",
    authenticatedAs: "تم التحقق خادميًا باسم",
    pay: "ادفع بـ Pi",
    paying: "جارٍ تنفيذ الدفع…",
    paymentStatus: "حالة الدفع",
    noPayment: "لم يبدأ أي دفع بعد",
    approved: "وافق الخادم، بانتظار إرسال المعاملة",
    completed: "اكتمل الدفع وتحقّق الخادم منه",
    cancelled: "أُلغي الدفع",
    created: "أُنشئ الدفع",
    incompleteFound: "وُجد دفع ناقص سابق، جارٍ تسويته عبر الخادم…",
    error: "حدث خطأ",
    retry: "أعد المحاولة",
    language: "English",
    honestNote:
      "لا توجد أرقام تجريبية هنا: المبلغ من إعدادات الخادم، والهوية وحالة الدفع من تحقق الخادم وقاعدة البيانات.",
  },
  en: {
    subtitle: "Decentralized AI Compute Mesh",
    description:
      "A decentralized compute routing network on Pi Network that splits heavy workloads across verified worker nodes with instant Pi settlement.",
    phase: "Phase 1: Pi authentication and sandbox U2A payment only",
    outsidePi:
      "Open this app inside Pi Browser to authenticate and pay. These steps do not work in a regular browser.",
    sdkLoading: "Loading Pi SDK…",
    sdkReady: "Pi SDK is ready inside Pi Browser",
    sdkFailed: "Could not load the Pi SDK. Check your connection and retry.",
    configLoading: "Reading server configuration…",
    configError: "Could not read server configuration.",
    notConfigured:
      "The server is not configured yet: complete the environment variables and database before authenticating or paying.",
    sandbox: "Sandbox mode (Test Pi)",
    production: "Production mode",
    amount: "Test payment amount",
    authenticate: "Authenticate with Pi",
    authenticating: "Authenticating and verifying on the server…",
    authenticatedAs: "Server-verified as",
    pay: "Pay with Pi",
    paying: "Processing payment…",
    paymentStatus: "Payment status",
    noPayment: "No payment has started yet",
    approved: "Server approved; waiting for the transaction",
    completed: "Payment completed and verified by the server",
    cancelled: "Payment cancelled",
    created: "Payment created",
    incompleteFound: "A previous incomplete payment was found; settling it via the server…",
    error: "An error occurred",
    retry: "Retry",
    language: "العربية",
    honestNote:
      "No sample numbers here: the amount comes from server configuration, and identity and payment status come from server verification and the database.",
  },
} as const;
