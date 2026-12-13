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
  totalMicros?: number;
  acceptedMicros?: number;
  failedMicros?: number;
  progressPercent?: number;
  refund_pi?: number;
  billed_from_balance?: boolean;
}

interface AvailableNode {
  nodeId: string;
  username: string | null;
  label: string;
  capabilities: {
    cpuCores: number | null;
    deviceMemoryGb: number | null;
    connectionType: string | null;
    downlinkMbps: number | null;
    rttMs: number | null;
    platform: string | null;
    sessionUptimeSeconds: number;
  };
  performance: {
    reputation: number;
    tasksDone: number;
    tasksFailed: number;
    avgExecMs: number | null;
    disconnects: number;
  };
  pricePerMinute: number;
}

interface Rental {
  id: string;
  status: string;
  escrow_status: string;
  duration_minutes: number;
  price_per_minute: number;
  total_price: number;
  worker_amount: number;
  refund_amount: number;
  heartbeats: number;
  verified_chunks: number;
  ends_at: string | null;
  role: string;
  requester_username: string | null;
  worker_username: string | null;
}

interface BalanceSummary {
  balance: number | null;
  migrationRequired: boolean;
  ledger: Array<{
    id: string;
    kind: string;
    amount: number;
    balanceAfter: number | null;
    paymentId: string | null;
    createdAt: string;
  }>;
  spendToday: number;
  runningServices: number;
  topupPurpose: string;
  topupMin: number;
  topupMax: number;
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
    subtitle: "Decentralized Cloud, All in One",
    phase: "P7: تسوية A2U وسجل شفافية Merkle وتدقيق",
    home: "الرئيسية",
    deploy: "نشر",
    servers: "خوادم",
    functions: "دوال",
    sites: "مواقع",
    storage: "تخزين",
    compute: "حوسبة",
    provider: "مزود",
    audit: "تدقيق",
    comingSoon: "قادمة في مرحلة لاحقة",
    comingNote: "هذه الخدمة غير مبنية بعد، ولا تعرض أي أرقام حتى تعمل فعليًا على عقد الشبكة.",
    unifiedBalance: "رصيدي الموحد Pi",
    topup: "شحن الرصيد بـ Pi",
    topupAmount: "مبلغ الشحن Pi",
    topupLimits: "الحدود من الخادم",
    topupDone: "شُحن رصيدك وقُيد في قاعدة البيانات.",
    balanceMigration: "الرصيد غير متاح حتى تشغيل ترحيل P1 في قاعدة البيانات.",
    spendToday: "إنفاق اليوم Pi",
    runningServices: "خدمات جارية",
    alerts: "تنبيهات",
    noAlerts: "لا تنبيهات. كل شيء يعمل.",
    alertPending: "لديك مستحقات معلقة ستُصرف أوتوماتيكيًا عند بلوغ الحد الأدنى.",
    alertNoNodes: "لا عقد متاحة الآن على الشبكة.",
    alertBalanceMigration: "ترحيل الرصيد P1 لم يُشغّل بعد في قاعدة البيانات.",
    ledger: "سجل حركات الرصيد",
    noLedger: "لا حركات بعد. الفراغ هنا حقيقي من قاعدة البيانات.",
    deployNote: "اختر خدمة عاملة الآن: خوادم بالكراء أو حوسبة موزعة. البقية قادمة في مراحل لاحقة.",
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
    liveUpdated: "بيانات حية، آخر تحديث",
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
    imageCompress: "ضغط صورة بتكميم ألوان",
    textTransform: "تحويل نصي",
    dataConvert: "تحويل بيانات",
    operation: "العملية المسموحة",
    colorLevels: "مستويات الألوان",
    createBalance: "إنشاء المهمة والخصم من رصيدي الموحد",
    computeNote: "كل قطعة تنفذها عقدتان مختلفتان (متصفح Pi أو وكيل مزود) ولا تُقبل إلا بتطابق البصمات، وثالث عند الاختلاف. الخصم من رصيدك الموحد واسترداد نسبي أوتوماتيكي عند فشل قطع.",
    progress: "تقدم موثق",
    downloadResult: "تنزيل النتيجة JSON",
    refunded: "استُرد Pi",
    catFailover: "سجل أحداث تجاوز الفشل لكل الخدمات",
    noFailover: "لا أحداث تجاوز بعد. الفراغ حقيقي من قاعدة البيانات.",
    failoverEvents: "أحداث تجاوز فشل",
    computeBilled: "حوسبة مفوترة Pi",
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
    rental: "كراء",
    catAvailable: "العقد المتاحة الآن بمواصفاتها الحقيقية",
    catRent: "استئجار عقدة",
    catMyRentals: "جلسات الكراء الخاصة بي",
    duration: "المدة بالدقائق",
    autoRent: "الشبكة تختار أفضل عقدة وتستأجرها",
    rentThis: "استئجار هذه العقدة",
    noNodes: "لا عقد متاحة الآن. افتح التطبيق من حساب آخر لتصبح عقدته متاحة أوتوماتيكيًا.",
    noRentals: "لا جلسات كراء بعد.",
    unavailable: "غير متاح",
    cores: "أنوية",
    memory: "ذاكرة GB",
    connection: "الاتصال",
    platform: "المنصة",
    perMinute: "Pi/دقيقة",
    escrowNote: "الدفع محجوز عند التطبيق ويُحرر للعامل بإثبات النبض أو يُسترد عند موت العقدة، أوتوماتيكيًا.",
    rentalCreated: "بدأت جلسة الكراء والدفع محجوز؛ التحرير أو الاسترداد أوتوماتيكي.",
    cancelRental: "إنهاء/إلغاء الجلسة",
    rentalsActive: "جلسات كراء نشطة",
    escrowHeld: "محجوز Pi",
    mySpecs: "مواصفات عقدتي الحقيقية",
    catRegistry: "سجل عقد المزودين الحقيقي",
    catAgent: "وكيل المزود على جهازك أو خادمك",
    pairingCode: "إنشاء رمز اقتران الوكيل",
    installNote: "شغّل هذا الأمر على جهازك؛ يتصل الوكيل صادرًا فقط ويسجل نفسه أوتوماتيكيًا ويقيس أداءه الحقيقي.",
    noProviders: "لا عقد مزودين مسجلة بعد. الفراغ حقيقي من قاعدة البيانات.",
    benchmarkScore: "درجة القياس",
    cachedAssets: "أصول مخزنة",
    providersOnline: "عقد مزودين متاحة",
    sitesTotal: "مواقع منشورة",
    cdnAssets: "أصول CDN",
    cdnHits: "تقديمات من العقد",
    cdnOrigin: "تقديمات المنسق",
    catPublishSite: "نشر موقع ثابت موثق",
    siteSlug: "اسم الموقع (حروف صغيرة وأرقام وشرطات)",
    siteFiles: "ملفات الموقع",
    publishSite: "نشر الموقع وتوقيع manifest",
    sitePublished: "نُشر الموقع؛ كل أصل معنون ببصمته والـmanifest موقعة بمفتاحك.",
    mySites: "مواقعي المنشورة",
    noSites: "لا مواقع منشورة بعد.",
    verifySite: "التحقق من أصول الموقع",
    siteVerified: "تحقق ناجح: كل أصل يطابق بصمته في manifest الموقعة.",
    p2Migration: "خدمات P2 غير متاحة حتى تشغيل ترحيلها في قاعدة البيانات.",
    catContainers: "خادم حاوية جديد على عقد الشبكة",
    catMyServers: "خوادم الحاويات الخاصة بي",
    serverName: "اسم الخادم (حروف صغيرة وأرقام وشرطات)",
    sourceType: "مصدر الخادم",
    sourceImage: "صورة Docker",
    sourceDockerfile: "Dockerfile",
    sourceGit: "مستودع Git",
    sourceRef: "مرجع الصورة أو رابط المستودع أو نص Dockerfile",
    plan: "الخطة والسعر بالساعة من الخادم",
    envVars: "متغيرات بيئة اختيارية، سطر لكل KEY=value",
    deployServer: "نشر الخادم (يُفوتر من رصيدك بالقياس)",
    serverNote: "توظف الشبكة أفضل عقدة متاحة أوتوماتيكيًا، والخصم من رصيدك الموحد بإيصالات قياس موقعة، وإيقاف أوتوماتيكي بعد فترة سماح عند نفاد الرصيد. لا رابط عام بعد: الدخول المباشر للحاوية يأتي مع نفق ingress لاحقًا.",
    noServers: "لا خوادم حاويات بعد.",
    stopServer: "إيقاف",
    startServer: "تشغيل/إعادة نشر",
    deleteServer: "حذف",
    billed: "فوتر Pi",
    catPlacement: "سجل توظيف الخوادم بانهيار الدرجة",
    noPlacement: "لا قرارات توظيف بعد.",
    serversRunning: "خوادم حاويات جارية",
    p3Migration: "خوادم الحاويات غير متاحة حتى تشغيل ترحيل P3 في قاعدة البيانات.",
    serverCreated: "أُنشئ الخادم؛ التوظيف والفوترة أوتوماتيكيان من رصيدك.",
    catDeployFunction: "نشر دالة حافة",
    functionName: "اسم الدالة (حروف صغيرة وأرقام وشرطات)",
    functionMode: "وضع التنفيذ",
    modeFast: "سريع: عقدة واحدة وفحوص عشوائية",
    modeVerified: "موثق: تنفيذ مكرر وتصويت أغلبية",
    functionSourceType: "نوع المصدر",
    functionSource: "مصدر JS يصدّر handler(input, ctx) أو وحدة WASM بصيغة base64 تصدّر run()",
    fetchAllowlist: "مضيفو fetch المسموحون، مفصولون بفواصل",
    deployFunction: "نشر الدالة",
    functionCreated: "نُشرت الدالة على الشبكة.",
    functionNote: "توجّه الشبكة الاستدعاء لأقرب عقدة سليمة بزمن استجابة مقاس، والخصم من رصيدك الموحد لكل استدعاء. حدود صارمة: زمن وذاكرة، بلا ملفات ولا sockets، وfetch لقائمة السماح فقط.",
    catMyFunctions: "دوالّي",
    noFunctions: "لا دوال بعد.",
    invokeInput: "إدخال الاستدعاء",
    invoke: "استدعاء",
    invocationSent: "أُرسل الاستدعاء إلى عقد الشبكة؛ النتيجة تظهر في السجل.",
    catInvocations: "سجل الاستدعاءات الحقيقي",
    noInvocations: "لا استدعاءات بعد.",
    coldStart: "بدء بارد مقاس ms",
    pricePerInvocation: "سعر الاستدعاء Pi من الخادم",
    p4Migration: "دوال الحافة غير متاحة حتى تشغيل ترحيل P4 في قاعدة البيانات.",
    catStorage: "تخزين مشفر بترميز محو",
    storageWarn: "تحذير: التشفير AES-GCM يتم في جهازك ومفتاحك لا يغادره أبدًا. البيانات الحساسة يجب أن تشفرها أنت؛ إن فقدت المفتاح لا يمكن استرجاع ملفاتك، ولا يستطيع التطبيق ولا العقد قراءتها.",
    storageNote: "يُقسم النص المشفر إلى 10 شظايا بيانات + 6 تكافؤ على مزودين مختلفين، ويُسترجع من أي 10. تحديات إثبات تخزين عشوائية وإصلاح أوتوماتيكي عند فشل عقدة. الخصم من رصيدك الموحد لكل رفع.",
    generateKey: "توليد مفتاح تشفير جديد",
    importKey: "استيراد مفتاحي",
    keyPlaceholder: "الصق مفتاح التشفير المحفوظ لديك",
    keyReady: "المفتاح جاهز في جهازك فقط. احفظه خارج التطبيق قبل الرفع.",
    bucketName: "اسم الدلو (حروف صغيرة وأرقام وشرطات)",
    createBucket: "إنشاء دلو",
    objectKey: "مفتاح الكائن (مسار الملف)",
    objectFile: "الملف المراد تشفيره ورفعه",
    uploadObject: "تشفير ورفع",
    uploadDone: "رُفع الكائن مشفرًا ووُزعت شظاياه على الشبكة.",
    myBuckets: "دلائي",
    noBuckets: "لا دلاء بعد.",
    myObjects: "كائناتي المشفرة",
    noObjects: "لا كائنات بعد.",
    downloadObject: "تنزيل وفك تشفير",
    deleteObject: "حذف",
    shardsHealth: "شظايا مخزنة/الكل",
    repairs: "إصلاحات",
    challenges: "تحديات إثبات ناجحة/فاشلة",
    pricePerMb: "سعر الميغابايت Pi من الخادم",
    p5Migration: "التخزين غير متاح حتى تشغيل ترحيل P5 في قاعدة البيانات.",
    storageObjectsStat: "كائنات تخزين",
    catAudit: "جذور Merkle المنشورة علنًا",
    auditNote: "كل حقبة ساعية تجمع إيصالات حقيقية في شجرة Merkle، وتُبنى عند إقلاع الخادم وقراءة اللوحة ونداء التسوية اليومي. الجذور منشورة على نقطة عامة؛ لا تُثبت في مذكرة معاملة Pi لأن الوثائق الرسمية لا تسمح بذلك.",
    noRoots: "لا جذور منشورة بعد. الفراغ حقيقي حتى تكتمل أول حقبة ويُشغّل ترحيل P7.",
    receiptKey: "مفتاح الإيصال للتحقق من برهانه",
    verifyProof: "جلب البرهان والتحقق منه",
    proofValid: "برهان صالح: الإيصال داخل الجذر المنشور.",
    proofInvalid: "برهان غير صالح أو إيصال غير موجود.",
    catAbuse: "إبلاغ عن إساءة",
    abuseCategory: "تصنيف البلاغ",
    abuseDescription: "وصف البلاغ",
    sendAbuse: "إرسال البلاغ",
    abuseSent: "أُرسل البلاغ وسُجل للمراجعة.",
    auditEpochs: "حقب مدققة",
    refundsTotal: "استردادات Pi",
    earningsHeld: "أرباح محجوزة Pi",
    shardsStoredStat: "شظايا مخزنة على العقد",
  },
  en: {
    subtitle: "Decentralized Cloud, All in One",
    phase: "P7: A2U settlement, Merkle transparency ledger and audit",
    home: "Home",
    deploy: "Deploy",
    servers: "Servers",
    functions: "Functions",
    sites: "Sites",
    storage: "Storage",
    compute: "Compute",
    provider: "Provider",
    audit: "Audit",
    comingSoon: "Coming in a later phase",
    comingNote: "This service is not built yet and shows no numbers until it really runs on network nodes.",
    unifiedBalance: "My unified balance (Pi)",
    topup: "Top up balance with Pi",
    topupAmount: "Top-up amount (Pi)",
    topupLimits: "Server limits",
    topupDone: "Your balance was topped up and recorded in the database.",
    balanceMigration: "Balance is unavailable until the P1 migration runs in the database.",
    spendToday: "Spend today (Pi)",
    runningServices: "Running services",
    alerts: "Alerts",
    noAlerts: "No alerts. Everything works.",
    alertPending: "You have pending earnings that will be paid automatically at the minimum.",
    alertNoNodes: "No nodes are available on the network right now.",
    alertBalanceMigration: "The P1 balance migration has not run in the database yet.",
    ledger: "Balance ledger",
    noLedger: "No movements yet. This empty state is real database data.",
    deployNote: "Pick a service that works now: rental servers or distributed compute. The rest come in later phases.",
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
    liveUpdated: "Live data, last updated",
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
    imageCompress: "Compress image by color quantization",
    textTransform: "Text transform",
    dataConvert: "Data conversion",
    operation: "Allowed operation",
    colorLevels: "Color levels",
    createBalance: "Create job and debit my unified balance",
    computeNote: "Each chunk runs on two different nodes (Pi Browser or provider agent) and is accepted only if hashes match, with a third on disagreement. Billed from your unified balance with automatic proportional refund on failed chunks.",
    progress: "Verified progress",
    downloadResult: "Download result JSON",
    refunded: "Refunded Pi",
    catFailover: "Failover event log for all services",
    noFailover: "No failover events yet. This empty state is real database data.",
    failoverEvents: "Failover events",
    computeBilled: "Compute billed Pi",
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
    rental: "Rental",
    catAvailable: "Available nodes now with real specs",
    catRent: "Rent a node",
    catMyRentals: "My rental sessions",
    duration: "Duration in minutes",
    autoRent: "Let the network pick and rent the best node",
    rentThis: "Rent this node",
    noNodes: "No nodes available now. Open the app from another account and its node becomes available automatically.",
    noRentals: "No rental sessions yet.",
    unavailable: "Unavailable",
    cores: "cores",
    memory: "GB RAM",
    connection: "Connection",
    platform: "Platform",
    perMinute: "Pi/min",
    escrowNote: "Payment is escrowed by the app and released on heartbeat proof or refunded if the node dies, automatically.",
    rentalCreated: "Rental session started with escrowed payment; release or refund is automatic.",
    cancelRental: "End/cancel session",
    rentalsActive: "Active rentals",
    escrowHeld: "Escrowed Pi",
    mySpecs: "My node real specs",
    catRegistry: "Real provider node registry",
    catAgent: "Provider agent on your device or server",
    pairingCode: "Create agent pairing code",
    installNote: "Run this on your device; the agent connects outbound only, self-registers automatically and measures its real performance.",
    noProviders: "No provider nodes registered yet. This empty state is real database data.",
    benchmarkScore: "Benchmark score",
    cachedAssets: "Cached assets",
    providersOnline: "Provider nodes online",
    sitesTotal: "Published sites",
    cdnAssets: "CDN assets",
    cdnHits: "Node serves",
    cdnOrigin: "Coordinator serves",
    catPublishSite: "Publish a verified static site",
    siteSlug: "Site name (lowercase letters, digits, dashes)",
    siteFiles: "Site files",
    publishSite: "Publish site and sign manifest",
    sitePublished: "Site published; every asset is content-addressed and the manifest is signed with your key.",
    mySites: "My published sites",
    noSites: "No published sites yet.",
    verifySite: "Verify site assets",
    siteVerified: "Verified: every asset matches its hash in the signed manifest.",
    p2Migration: "P2 services are unavailable until their database migration runs.",
    catContainers: "New container server on network nodes",
    catMyServers: "My container servers",
    serverName: "Server name (lowercase letters, digits, dashes)",
    sourceType: "Server source",
    sourceImage: "Docker image",
    sourceDockerfile: "Dockerfile",
    sourceGit: "Git repository",
    sourceRef: "Image reference, repository URL, or Dockerfile text",
    plan: "Plan and hourly price from the server",
    envVars: "Optional env vars, one KEY=value per line",
    deployServer: "Deploy server (metered from your balance)",
    serverNote: "The network places it on the best available node automatically; billing debits your unified balance via signed metering receipts, with auto-suspend after a grace period at zero balance. No public URL yet: direct ingress comes with a later tunnel phase.",
    noServers: "No container servers yet.",
    stopServer: "Stop",
    startServer: "Start/redeploy",
    deleteServer: "Delete",
    billed: "Billed Pi",
    catPlacement: "Server placement log with score breakdown",
    noPlacement: "No placement decisions yet.",
    serversRunning: "Container servers running",
    p3Migration: "Container servers are unavailable until the P3 migration runs.",
    serverCreated: "Server created; placement and billing are automatic from your balance.",
    catDeployFunction: "Deploy an edge function",
    functionName: "Function name (lowercase, digits, dashes)",
    functionMode: "Execution mode",
    modeFast: "Fast: one node plus random spot checks",
    modeVerified: "Verified: redundant execution and majority vote",
    functionSourceType: "Source type",
    functionSource: "JS source exporting handler(input, ctx), or a base64 WASM module exporting run()",
    fetchAllowlist: "Allowed fetch hosts, comma separated",
    deployFunction: "Deploy function",
    functionCreated: "Function deployed to the network.",
    functionNote: "The network routes each invocation to the nearest healthy node by measured latency, billed per call from your unified balance. Strict limits: time and memory, no files or sockets, fetch allow-list only.",
    catMyFunctions: "My functions",
    noFunctions: "No functions yet.",
    invokeInput: "Invocation input",
    invoke: "Invoke",
    invocationSent: "Invocation sent to network nodes; the result appears in the log.",
    catInvocations: "Real invocation log",
    noInvocations: "No invocations yet.",
    coldStart: "Measured cold start ms",
    pricePerInvocation: "Price per invocation (Pi, from server)",
    p4Migration: "Edge functions are unavailable until the P4 migration runs.",
    catStorage: "Encrypted erasure-coded storage",
    storageWarn: "Warning: AES-GCM encryption happens on your device and your key never leaves it. Sensitive data must be encrypted by you; if you lose the key your files cannot be recovered, and neither the app nor nodes can read them.",
    storageNote: "Ciphertext is split into 10 data + 6 parity shards across different providers and recovered from any 10. Random proof-of-storage challenges and automatic repair on node failure. Each upload is billed from your unified balance.",
    generateKey: "Generate a new encryption key",
    importKey: "Import my key",
    keyPlaceholder: "Paste your saved encryption key",
    keyReady: "Key is ready on your device only. Save it outside the app before uploading.",
    bucketName: "Bucket name (lowercase, digits, dashes)",
    createBucket: "Create bucket",
    objectKey: "Object key (file path)",
    objectFile: "File to encrypt and upload",
    uploadObject: "Encrypt and upload",
    uploadDone: "Object uploaded encrypted and its shards distributed to the network.",
    myBuckets: "My buckets",
    noBuckets: "No buckets yet.",
    myObjects: "My encrypted objects",
    noObjects: "No objects yet.",
    downloadObject: "Download and decrypt",
    deleteObject: "Delete",
    shardsHealth: "Shards stored/total",
    repairs: "Repairs",
    challenges: "Proof challenges passed/failed",
    pricePerMb: "Price per MB (Pi, from server)",
    p5Migration: "Storage is unavailable until the P5 migration runs.",
    storageObjectsStat: "Storage objects",
    shardsStoredStat: "Shards stored on nodes",
    catAudit: "Publicly published Merkle roots",
    auditNote: "Each hourly epoch aggregates real receipts into a Merkle tree, built on server startup, dashboard reads, and the daily settlement call. Roots are published on a public endpoint; they are not anchored in a Pi transaction memo because official docs do not allow that claim.",
    noRoots: "No roots published yet. This is real until the first epoch completes and the P7 migration runs.",
    receiptKey: "Receipt key to verify its proof",
    verifyProof: "Fetch and verify proof",
    proofValid: "Valid proof: the receipt is inside the published root.",
    proofInvalid: "Invalid proof or receipt not found.",
    catAbuse: "Report abuse",
    abuseCategory: "Report category",
    abuseDescription: "Report description",
    sendAbuse: "Send report",
    abuseSent: "Report sent and recorded for review.",
    auditEpochs: "Audited epochs",
    refundsTotal: "Refunds Pi",
    earningsHeld: "Held earnings Pi",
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
  const [tab, setTab] = useState<
    | "home" | "deploy" | "servers" | "functions" | "sites"
    | "storage" | "compute" | "provider" | "network" | "audit"
  >("home");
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
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const refreshingRef = useRef(false);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [jobPrice, setJobPrice] = useState<number | null>(null);
  const [taskType, setTaskType] = useState("word_count");
  const [text, setText] = useState("");
  const [imageDataUrl, setImageDataUrl] = useState("");
  const [targetWidth, setTargetWidth] = useState(256);
  const [operation, setOperation] = useState("uppercase");
  const [colorLevels, setColorLevels] = useState(16);
  const [failoverLog, setFailoverLog] = useState<Array<Record<string, unknown>>>([]);
  const [auditRoots, setAuditRoots] = useState<Array<Record<string, unknown>>>([]);
  const [receiptKey, setReceiptKey] = useState("");
  const [proofResult, setProofResult] = useState<string | null>(null);
  const [abuseCategory, setAbuseCategory] = useState("abuse");
  const [abuseDescription, setAbuseDescription] = useState("");
  const [availableNodes, setAvailableNodes] = useState<AvailableNode[]>([]);
  const [rentals, setRentals] = useState<Rental[]>([]);
  const [rentalDuration, setRentalDuration] = useState(15);
  const [mySpecs, setMySpecs] = useState<Record<string, unknown> | null>(null);
  const [balanceInfo, setBalanceInfo] = useState<BalanceSummary | null>(null);
  const [providers, setProviders] = useState<Array<Record<string, unknown>>>([]);
  const [myProviders, setMyProviders] = useState<Array<Record<string, unknown>>>([]);
  const [sites, setSites] = useState<Array<Record<string, unknown>>>([]);
  const [pairing, setPairing] = useState<string | null>(null);
  const [siteSlug, setSiteSlug] = useState("");
  const [siteFiles, setSiteFiles] = useState<File[]>([]);
  const [topupAmount, setTopupAmount] = useState(0.1);
  const [myServers, setMyServers] = useState<Array<Record<string, unknown>>>([]);
  const [serverPlans, setServerPlans] = useState<Array<Record<string, unknown>>>([]);
  const [placementLog, setPlacementLog] = useState<Array<Record<string, unknown>>>([]);
  const [serverName, setServerName] = useState("");
  const [sourceType, setSourceType] = useState("image");
  const [sourceRef, setSourceRef] = useState("");
  const [planId, setPlanId] = useState("nano");
  const [envText, setEnvText] = useState("");
  const [myFunctions, setMyFunctions] = useState<Array<Record<string, unknown>>>([]);
  const [invocations, setInvocations] = useState<Array<Record<string, unknown>>>([]);
  const [functionPrice, setFunctionPrice] = useState<number | null>(null);
  const [fnName, setFnName] = useState("");
  const [fnMode, setFnMode] = useState("fast");
  const [fnSourceType, setFnSourceType] = useState("js");
  const [fnSource, setFnSource] = useState("module.exports = async (input) => input.toUpperCase();");
  const [fnAllowlist, setFnAllowlist] = useState("");
  const [fnInput, setFnInput] = useState("");
  const [buckets, setBuckets] = useState<Array<Record<string, unknown>>>([]);
  const [storageObjects, setStorageObjects] = useState<Array<Record<string, unknown>>>([]);
  const [storageChallenges, setStorageChallenges] = useState<Record<string, number>>({});
  const [storagePrice, setStoragePrice] = useState<number | null>(null);
  const [bucketName, setBucketName] = useState("");
  const [objectKey, setObjectKey] = useState("");
  const [objectFile, setObjectFile] = useState<File | null>(null);
  const [keyText, setKeyText] = useState("");
  const [keyReady, setKeyReady] = useState(false);
  const storageKeyRef = useRef<CryptoKey | null>(null);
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
    // منع تراكب التحديثات وإيقافها والصفحة مخفية حتى لا تزدحم الشبكة
    if (refreshingRef.current || document.hidden) return;
    refreshingRef.current = true;
    try {
    try {
      const network = await api("/api/network", null);
      setStats(network.stats as Record<string, number>);
      setLastUpdated(new Date());
    } catch {
      setStats(null);
    }
    try {
      const placement = await api("/api/placement", null);
      setPlacementLog(placement.log as Array<Record<string, unknown>>);
    } catch {
      setPlacementLog([]);
    }
    try {
      const failover = await api("/api/failover", null);
      setFailoverLog(failover.events as Array<Record<string, unknown>>);
    } catch {
      setFailoverLog([]);
    }
    try {
      const audit = await api("/api/audit", null);
      setAuditRoots(audit.roots as Array<Record<string, unknown>>);
    } catch {
      setAuditRoots([]);
    }
    try {
      const registry = await api("/api/providers", null);
      setProviders(registry.providers as Array<Record<string, unknown>>);
    } catch {
      setProviders([]);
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
        try {
          const balanceData = await api("/api/balance", tokenRef.current);
          setBalanceInfo(balanceData as unknown as BalanceSummary);
        } catch {
          setBalanceInfo(null);
        }
        try {
          const [mine, mySites] = await Promise.all([
            api("/api/providers?mine=1", tokenRef.current),
            api("/api/sites", tokenRef.current),
          ]);
          setMyProviders(mine.providers as Array<Record<string, unknown>>);
          setSites(mySites.sites as Array<Record<string, unknown>>);
        } catch {
          setMyProviders([]);
          setSites([]);
        }
        try {
          const serverData = await api("/api/servers", tokenRef.current);
          setMyServers(serverData.servers as Array<Record<string, unknown>>);
          setServerPlans(serverData.plans as Array<Record<string, unknown>>);
        } catch {
          setMyServers([]);
          setServerPlans([]);
        }
        try {
          const fnData = await api("/api/functions", tokenRef.current);
          setMyFunctions(fnData.functions as Array<Record<string, unknown>>);
          setInvocations(fnData.invocations as Array<Record<string, unknown>>);
          setFunctionPrice(fnData.pricePerInvocationPi as number);
        } catch {
          setMyFunctions([]);
          setInvocations([]);
          setFunctionPrice(null);
        }
        try {
          const storageData = await api("/api/storage", tokenRef.current);
          setBuckets(storageData.buckets as Array<Record<string, unknown>>);
          setStorageObjects(storageData.objects as Array<Record<string, unknown>>);
          setStorageChallenges(storageData.challenges as Record<string, number>);
          setStoragePrice(storageData.pricePerMbPi as number);
        } catch {
          setBuckets([]);
          setStorageObjects([]);
          setStoragePrice(null);
        }
        try {
          const rentalData = await api("/api/rentals", tokenRef.current);
          setAvailableNodes(rentalData.availableNodes as AvailableNode[]);
          setRentals(rentalData.rentals as Rental[]);
        } catch {
          // قبل ترحيل المرحلة الثالثة تبقى قائمة الكراء فارغة بصدق
          setAvailableNodes([]);
          setRentals([]);
        }
      } catch {
        // تبقى القيم السابقة حتى ينجح التحديث التالي
      }
    }
    } finally {
      refreshingRef.current = false;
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
          : taskType === "image_compress"
            ? { imageDataUrl, targetWidth, colorLevels }
            : taskType === "text_transform" || taskType === "data_convert"
              ? { text, operation }
              : { text };
      const created = await api("/api/jobs", tokenRef.current, { taskType, input });
      const jobId = created.jobId as string;
      if (created.status === "running") {
        // فوترت من الرصيد الموحد وبدأت فورًا دون دفع U2A جديد
        setMessage(ui[language].jobCreated);
        setBusy(null);
        void refresh();
        return;
      }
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

  // مواصفات حقيقية من متصفح هذا الجهاز؛ ما لا يتوفر يبقى غير متاح بصدق
  const collectCapabilities = useCallback(() => {
    const nav = navigator as Navigator & {
      deviceMemory?: number;
      connection?: { effectiveType?: string; downlink?: number; rtt?: number };
      userAgentData?: { platform?: string };
    };
    const caps = {
      cpuCores: nav.hardwareConcurrency ?? null,
      deviceMemoryGb: nav.deviceMemory ?? null,
      connectionType: nav.connection?.effectiveType ?? null,
      downlinkMbps: nav.connection?.downlink ?? null,
      rttMs: nav.connection?.rtt ?? null,
      platform: nav.userAgentData?.platform ?? nav.platform ?? null,
      sessionUptimeSeconds: Math.floor(performance.now() / 1000),
    };
    setMySpecs(caps);
    return caps;
  }, []);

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
        capabilities: collectCapabilities(),
      });
      workingRef.current = true;
      setWorking(true);
      void workerLoop();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "register_failed");
    }
  }, [workerLoop, collectCapabilities]);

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
        void api("/api/worker", tokenRef.current, {
          action: "heartbeat",
          capabilities: collectCapabilities(),
        }).catch(
          () => undefined,
        );
      }
    };
    beat();
    const timer = window.setInterval(beat, 10_000);
    return () => window.clearInterval(timer);
  }, [working, collectCapabilities]);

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

  // استئجار عقدة مختارة أو أفضل عقدة تختارها الشبكة، بدفع U2A محجوز
  async function createRental(nodeId?: string) {
    if (!window.Pi || !tokenRef.current) return;
    setBusy("rental");
    setError(null);
    setMessage(null);
    try {
      const created = await api("/api/rentals", tokenRef.current, {
        nodeId: nodeId ?? null,
        durationMinutes: rentalDuration,
      });
      const rentalId = created.rentalId as string;
      const totalPrice = created.totalPrice as number;
      const purpose = created.purpose as string;
      const token = tokenRef.current;
      window.Pi.createPayment(
        {
          amount: totalPrice,
          memo: "linko node rental escrow",
          metadata: { purpose, rentalId },
        },
        {
          onReadyForServerApproval: (paymentId) => {
            void api(`/api/rentals/${rentalId}/pay`, token, {
              action: "approve",
              paymentId,
            }).catch((e: Error) => setError(e.message));
          },
          onReadyForServerCompletion: (paymentId, txid) => {
            void api(`/api/rentals/${rentalId}/pay`, token, {
              action: "complete",
              paymentId,
              txid,
            })
              .then(() => {
                setMessage(ui[language].rentalCreated);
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
      setError(caught instanceof Error ? caught.message : "rental_failed");
      setBusy(null);
    }
  }

  async function cancelRental(rentalId: string) {
    if (!tokenRef.current) return;
    try {
      await api("/api/rentals", tokenRef.current, { action: "cancel", rentalId });
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "rental_cancel_failed");
    }
  }

  // شحن الرصيد الموحد بدفع U2A حقيقي؛ الخادم يفرض الحدود ويقيد مرة واحدة
  function topup() {
    if (!window.Pi || !tokenRef.current || !balanceInfo) return;
    setBusy("topup");
    setError(null);
    setMessage(null);
    const token = tokenRef.current;
    window.Pi.createPayment(
      {
        amount: topupAmount,
        memo: "linko unified balance top-up",
        metadata: { purpose: balanceInfo.topupPurpose },
      },
      {
        onReadyForServerApproval: (paymentId) => {
          void api("/api/payments/approve", token, { paymentId }).catch(
            (e: Error) => {
              setError(e.message);
              setBusy(null);
            },
          );
        },
        onReadyForServerCompletion: (paymentId, txid) => {
          void api("/api/payments/complete", token, { paymentId, txid })
            .then(() => {
              setMessage(ui[language].topupDone);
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

  // جلب برهان إيصال من API العام والتحقق المعروض من الخادم
  async function verifyReceiptProof() {
    setBusy("audit");
    setProofResult(null);
    try {
      const data = await api(`/api/audit?receiptKey=${encodeURIComponent(receiptKey.trim())}`, null);
      setProofResult(data.valid === true ? t.proofValid : t.proofInvalid);
    } catch {
      setProofResult(t.proofInvalid);
    } finally {
      setBusy(null);
    }
  }

  // إرسال بلاغ إساءة بمصادقة Pi
  async function sendAbuseReport() {
    if (!tokenRef.current) return;
    setBusy("abuse");
    setError(null);
    try {
      await api("/api/abuse", tokenRef.current, {
        category: abuseCategory,
        description: abuseDescription.trim(),
      });
      setMessage(t.abuseSent);
      setAbuseDescription("");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "abuse_report_failed");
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


  // تسلسل JSON حتمي مطابق للخادم لتوقيع manifest
  function canonicalJson(value: unknown): string {
    if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }

  function toBase64(bytes: Uint8Array): string {
    let binary = "";
    bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
    return btoa(binary);
  }

  // نشر موقع: بصمة كل ملف، manifest موقعة بمفتاح يولد في المتصفح ولا يغادره خاصه
  async function publishSite() {
    if (!tokenRef.current || siteFiles.length === 0) return;
    setBusy("site");
    setError(null);
    try {
      const files = [];
      const assets = [];
      for (const file of siteFiles) {
        const data = new Uint8Array(await file.arrayBuffer());
        const digest = await crypto.subtle.digest("SHA-256", data);
        const cid = [...new Uint8Array(digest)]
          .map((b) => b.toString(16).padStart(2, "0"))
          .join("");
        const contentType = file.type || "application/octet-stream";
        files.push({ path: file.name, cid, size: data.length, contentType });
        assets.push({ path: file.name, dataBase64: toBase64(data) });
      }
      const manifest = { slug: siteSlug, files };
      const pair = await crypto.subtle.generateKey(
        { name: "ECDSA", namedCurve: "P-256" },
        true,
        ["sign", "verify"],
      );
      const signature = await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        pair.privateKey,
        new TextEncoder().encode(canonicalJson(manifest)),
      );
      const clientPublicKey = await crypto.subtle.exportKey("jwk", pair.publicKey);
      await api("/api/sites", tokenRef.current, {
        slug: siteSlug,
        manifest,
        signature: toBase64(new Uint8Array(signature)),
        clientPublicKey: clientPublicKey as unknown as Record<string, unknown>,
        assets: assets as unknown as Record<string, unknown>,
      });
      setMessage(t.sitePublished);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "site_failed");
    } finally {
      setBusy(null);
    }
  }

  // التحقق عند العميل: جلب كل أصل ومطابقة بصمته مع manifest قبل قبوله
  async function verifySite(slug: string) {
    setBusy("verify");
    setError(null);
    try {
      const data = await api(`/api/cdn/${slug}/manifest.json`, null);
      const manifest = data.manifest as { files: Array<{ path: string; cid: string }> };
      for (const file of manifest.files) {
        const response = await fetch(`/api/cdn/${slug}/${file.path}`);
        if (!response.ok) throw new Error("asset_fetch_failed");
        const digest = await crypto.subtle.digest("SHA-256", await response.arrayBuffer());
        const cid = [...new Uint8Array(digest)]
          .map((b) => b.toString(16).padStart(2, "0"))
          .join("");
        if (cid !== file.cid) throw new Error("cid_mismatch");
      }
      setMessage(t.siteVerified);
    } catch (err) {
      setError(err instanceof Error ? err.message : "verify_failed");
    } finally {
      setBusy(null);
    }
  }

  // نشر خادم حاوية يُوظف ويُفوتر أوتوماتيكيًا من الرصيد الموحد
  async function createContainerServer() {
    if (!tokenRef.current) return;
    setBusy("server");
    setError(null);
    setMessage(null);
    try {
      const envVars: Record<string, string> = {};
      for (const line of envText.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const eq = trimmed.indexOf("=");
        if (eq > 0) envVars[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1);
      }
      await api("/api/servers", tokenRef.current, {
        action: "create",
        name: serverName,
        sourceType,
        sourceRef,
        planId,
        envVars,
        autoRenew: true,
      });
      setMessage(t.serverCreated);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "server_failed");
    } finally {
      setBusy(null);
    }
  }

  async function containerServerAction(serverId: string, action: string) {
    if (!tokenRef.current) return;
    try {
      await api("/api/servers", tokenRef.current, { action, serverId });
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "server_failed");
    }
  }

  // نشر دالة حافة واستدعاؤها على عقد الشبكة بفوترة من الرصيد
  async function deployFunction() {
    if (!tokenRef.current) return;
    setBusy("function");
    setError(null);
    setMessage(null);
    try {
      await api("/api/functions", tokenRef.current, {
        action: "create",
        name: fnName,
        mode: fnMode,
        sourceType: fnSourceType,
        source: fnSource,
        fetchAllowlist: fnAllowlist,
      });
      setMessage(t.functionCreated);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "function_failed");
    } finally {
      setBusy(null);
    }
  }

  async function invokeFn(functionId: string) {
    if (!tokenRef.current) return;
    setBusy("invoke");
    setError(null);
    setMessage(null);
    try {
      await api("/api/functions", tokenRef.current, {
        action: "invoke",
        functionId,
        input: fnInput,
      });
      setMessage(t.invocationSent);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "invoke_failed");
    } finally {
      setBusy(null);
    }
  }

  // تخزين مشفر: المفتاح يولد ويبقى في هذا الجهاز فقط ولا يُرسل للخادم أبدًا
  function bytesToBase64Url(bytes: Uint8Array): string {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  async function generateKey() {
    setError(null);
    try {
      const key = await crypto.subtle.generateKey(
        { name: "AES-GCM", length: 256 },
        true,
        ["encrypt", "decrypt"],
      );
      storageKeyRef.current = key;
      const raw = await crypto.subtle.exportKey("raw", key);
      setKeyText(bytesToBase64Url(new Uint8Array(raw)));
      setKeyReady(true);
      setMessage(t.keyReady);
    } catch (err) {
      setError(err instanceof Error ? err.message : "key_failed");
    }
  }

  async function importKey() {
    setError(null);
    try {
      const padded = keyText.trim().replace(/-/g, "+").replace(/_/g, "/")
        .padEnd(Math.ceil(keyText.trim().length / 4) * 4, "=");
      const raw = Uint8Array.from(atob(padded), (ch) => ch.charCodeAt(0));
      storageKeyRef.current = await crypto.subtle.importKey(
        "raw",
        raw as BufferSource,
        { name: "AES-GCM" },
        true,
        ["encrypt", "decrypt"],
      );
      setKeyReady(true);
      setMessage(t.keyReady);
    } catch (err) {
      setError(err instanceof Error ? err.message : "key_failed");
    }
  }

  async function storageRequest(
    method: string,
    bucket: string,
    key?: string,
    body?: BodyInit,
    headers?: Record<string, string>,
  ): Promise<Response> {
    const params = new URLSearchParams({ bucket });
    if (key) params.set("key", key);
    const response = await fetch(`/api/storage?${params.toString()}`, {
      method,
      headers: {
        ...(tokenRef.current ? { Authorization: `Bearer ${tokenRef.current}` } : {}),
        ...headers,
      },
      body,
    });
    if (!response.ok) {
      const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      throw new Error(typeof data.error === "string" ? data.error : `http_${response.status}`);
    }
    return response;
  }

  async function createBucket() {
    if (!tokenRef.current) return;
    setBusy("bucket");
    setError(null);
    try {
      await storageRequest("PUT", bucketName);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "bucket_failed");
    } finally {
      setBusy(null);
    }
  }

  async function uploadObject() {
    if (!tokenRef.current || !storageKeyRef.current || !objectFile) return;
    setBusy("upload");
    setError(null);
    setMessage(null);
    try {
      const plain = new Uint8Array(await objectFile.arrayBuffer());
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const cipher = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv: iv as BufferSource },
        storageKeyRef.current,
        plain as BufferSource,
      );
      await storageRequest("PUT", bucketName, objectKey || objectFile.name, cipher, {
        "x-linko-iv": bytesToBase64Url(iv),
        "x-linko-plain-size": String(plain.length),
        "x-linko-content-type": objectFile.type || "application/octet-stream",
      });
      setMessage(t.uploadDone);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "upload_failed");
    } finally {
      setBusy(null);
    }
  }

  async function downloadObject(bucket: string, key: string) {
    if (!tokenRef.current || !storageKeyRef.current) return;
    setBusy("download");
    setError(null);
    try {
      const response = await storageRequest("GET", bucket, key);
      const ivText = response.headers.get("x-linko-iv") ?? "";
      const padded = ivText.replace(/-/g, "+").replace(/_/g, "/")
        .padEnd(Math.ceil(ivText.length / 4) * 4, "=");
      const iv = Uint8Array.from(atob(padded), (ch) => ch.charCodeAt(0));
      const cipher = await response.arrayBuffer();
      const plain = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: iv as BufferSource },
        storageKeyRef.current,
        cipher,
      );
      const blob = new Blob([plain], {
        type: response.headers.get("x-linko-content-type") ?? "application/octet-stream",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = key.split("/").pop() || "linko-object";
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "download_failed");
    } finally {
      setBusy(null);
    }
  }

  async function deleteStorageObject(bucket: string, key: string) {
    if (!tokenRef.current) return;
    try {
      await storageRequest("DELETE", bucket, key);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "delete_failed");
    }
  }

  // تنزيل نتيجة مهمة منتهية كملف JSON بمصادقة صاحبها
  async function downloadJobResult(jobId: string) {
    if (!tokenRef.current) return;
    try {
      const response = await fetch(`/api/jobs/${jobId}/result`, {
        headers: { Authorization: `Bearer ${tokenRef.current}` },
      });
      if (!response.ok) throw new Error(`http_${response.status}`);
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `linko-job-${jobId}.json`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "download_failed");
    }
  }

  // رمز اقتران يربط وكيل المزود بحساب صاحبه
  async function createPairing() {
    if (!tokenRef.current) return;
    setBusy("pairing");
    setError(null);
    try {
      const data = await api("/api/providers", tokenRef.current, {
        action: "pairing_code",
      });
      setPairing(data.code as string);
    } catch (err) {
      setError(err instanceof Error ? err.message : "pairing_failed");
    } finally {
      setBusy(null);
    }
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
    [t.rentalsActive, stats?.rentals_active ?? null],
    [t.escrowHeld, stats?.escrow_held ?? null],
    [t.providersOnline, stats?.providers_online ?? null],
    [t.sitesTotal, stats?.sites_total ?? null],
    [t.cdnAssets, stats?.cdn_assets ?? null],
    [t.cdnHits, stats?.cdn_node_hits ?? null],
    [t.cdnOrigin, stats?.cdn_origin_serves ?? null],
    [t.serversRunning, stats?.servers_running ?? null],
    [t.storageObjectsStat, stats?.storage_objects ?? null],
    [t.shardsStoredStat, stats?.shards_stored ?? null],
    [t.failoverEvents, stats?.failover_events ?? null],
    [t.computeBilled, stats?.compute_billed_pi ?? null],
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
          {lastUpdated && (
            <p className="liveDot on">
              {t.liveUpdated}{" "}
              <span dir="ltr">
                {lastUpdated.toLocaleTimeString(language === "ar" ? "ar-DZ" : "en-GB")}
              </span>
            </p>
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
              ["home", t.home],
              ["deploy", t.deploy],
              ["servers", t.servers],
              ["functions", t.functions],
              ["sites", t.sites],
              ["storage", t.storage],
              ["compute", t.compute],
              ["provider", t.provider],
              ["network", t.network],
              ["audit", t.audit],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={tab === key ? "tab active" : "tab"}
              aria-current={tab === key ? "page" : undefined}
              aria-pressed={tab === key}
              onClick={() => setTab(key)}
            >
              {label}
            </button>
          ))}
        </nav>


        {tab === "home" && (
          <div className="panel">
            <div className="statsGrid">
              <div className="statCard">
                <strong dir="ltr">{balanceInfo ? (balanceInfo.balance ?? "—") : "…"}</strong>
                <span>{t.unifiedBalance}</span>
              </div>
              <div className="statCard">
                <strong dir="ltr">{balanceInfo ? balanceInfo.runningServices : "…"}</strong>
                <span>{t.runningServices}</span>
              </div>
              <div className="statCard">
                <strong dir="ltr">{balanceInfo ? balanceInfo.spendToday : "…"}</strong>
                <span>{t.spendToday}</span>
              </div>
              <div className="statCard">
                <strong dir="ltr">{profile ? profile.pendingBalance : "…"}</strong>
                <span>{t.balance}</span>
              </div>
            </div>
            {balanceInfo?.migrationRequired ? (
              <p className="warn">{t.balanceMigration}</p>
            ) : (
              <>
                <label>
                  {t.topupAmount}
                  <input
                    type="number"
                    step="0.01"
                    min={balanceInfo?.topupMin}
                    max={balanceInfo?.topupMax}
                    value={topupAmount}
                    onChange={(e) => setTopupAmount(Number(e.target.value))}
                  />
                </label>
                {balanceInfo && (
                  <p className="note">
                    {t.topupLimits}:{" "}
                    <span dir="ltr">
                      {balanceInfo.topupMin} – {balanceInfo.topupMax} Pi
                    </span>
                  </p>
                )}
                <button
                  type="button"
                  className="primary accent"
                  disabled={!username || busy !== null || !balanceInfo}
                  onClick={topup}
                >
                  {t.topup}
                </button>
              </>
            )}
            <h2 className="sectionTitle">{t.alerts}</h2>
            {(() => {
              const alerts: string[] = [];
              if (balanceInfo?.migrationRequired) alerts.push(t.alertBalanceMigration);
              if (profile && profile.pendingBalance > 0) alerts.push(t.alertPending);
              if (stats && stats.nodes_online === 0) alerts.push(t.alertNoNodes);
              return alerts.length === 0 ? (
                <p className="note">{t.noAlerts}</p>
              ) : (
                <ul className="jobList">
                  {alerts.map((alert) => (
                    <li key={alert}>{alert}</li>
                  ))}
                </ul>
              );
            })()}
            <h2 className="sectionTitle">{t.ledger}</h2>
            {!balanceInfo || balanceInfo.ledger.length === 0 ? (
              <p className="note">{t.noLedger}</p>
            ) : (
              <ul className="jobList">
                {balanceInfo.ledger.map((entry) => (
                  <li key={entry.id}>
                    <span dir="ltr">
                      {entry.kind} · {entry.amount} Pi
                      {entry.balanceAfter !== null &&
                        ` · = ${entry.balanceAfter} Pi`}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {tab === "deploy" && (
          <div className="panel">
            <p className="note">{t.deployNote}</p>
            <button type="button" className="primary accent" onClick={() => setTab("servers")}>
              {t.servers}
            </button>
            <button type="button" className="primary accent" onClick={() => setTab("compute")}>
              {t.compute}
            </button>
            <button type="button" className="primary accent" onClick={() => setTab("sites")}>
              {t.sites}
            </button>
            <button type="button" className="primary accent" onClick={() => setTab("functions")}>
              {t.functions}
            </button>
            <button type="button" className="primary accent" onClick={() => setTab("storage")}>
              {t.storage}
            </button>
          </div>
        )}

        {tab === "audit" && (
          <div className="panel">
            <h2 className="sectionTitle">{t.catAudit}</h2>
            <p className="note">{t.auditNote}</p>
            <div className="statsGrid">
              <div className="statCard"><strong dir="ltr">{stats ? stats.audit_epochs ?? 0 : "…"}</strong><span>{t.auditEpochs}</span></div>
              <div className="statCard"><strong dir="ltr">{stats ? stats.refunds_total_pi ?? 0 : "…"}</strong><span>{t.refundsTotal}</span></div>
              <div className="statCard"><strong dir="ltr">{stats ? stats.earnings_held_pi ?? 0 : "…"}</strong><span>{t.earningsHeld}</span></div>
            </div>
            {auditRoots.length === 0 && <p className="note">{t.noRoots}</p>}
            <ul className="list">
              {auditRoots.map((root) => (
                <li key={String(root.epochStart)}>
                  <span dir="ltr">{String(root.epochStart)}</span>
                  {" · "}{String(root.receiptCount)}
                  <br /><code dir="ltr">{String(root.merkleRoot)}</code>
                </li>
              ))}
            </ul>
            <label>{t.receiptKey}
              <input value={receiptKey} onChange={(e) => setReceiptKey(e.target.value)} dir="ltr" />
            </label>
            <button type="button" className="primary accent" disabled={busy !== null || !receiptKey.trim()} onClick={() => void verifyReceiptProof()}>
              {t.verifyProof}
            </button>
            {proofResult && <p className="note">{proofResult}</p>}
            <h2 className="sectionTitle">{t.catAbuse}</h2>
            <label>{t.abuseCategory}
              <select value={abuseCategory} onChange={(e) => setAbuseCategory(e.target.value)}>
                <option value="mining">mining</option>
                <option value="spam">spam</option>
                <option value="illegal_content">illegal_content</option>
                <option value="abuse">abuse</option>
                <option value="other">other</option>
              </select>
            </label>
            <label>{t.abuseDescription}
              <textarea value={abuseDescription} onChange={(e) => setAbuseDescription(e.target.value)} rows={3} />
            </label>
            <button type="button" className="primary" disabled={!username || busy !== null || abuseDescription.trim().length < 3} onClick={() => void sendAbuseReport()}>
              {t.sendAbuse}
            </button>
          </div>
        )}

        {tab === "storage" && (
          <div className="panel">
            <h2 className="sectionTitle">{t.catStorage}</h2>
            <p className="warn">{t.storageWarn}</p>
            <p className="note">{t.storageNote}</p>
            {storagePrice === null ? (
              <p className="warn">{t.p5Migration}</p>
            ) : (
              <p className="note">{t.pricePerMb}: {storagePrice}</p>
            )}
            <button type="button" className="primary accent" disabled={busy !== null} onClick={() => void generateKey()}>
              {t.generateKey}
            </button>
            <label>{t.keyPlaceholder}
              <textarea value={keyText} onChange={(e) => setKeyText(e.target.value)} dir="ltr" rows={2} />
            </label>
            <button type="button" className="primary" disabled={busy !== null || !keyText} onClick={() => void importKey()}>
              {t.importKey}
            </button>
            <label>{t.bucketName}
              <input value={bucketName} onChange={(e) => setBucketName(e.target.value.toLowerCase())} dir="ltr" />
            </label>
            <button type="button" className="primary accent" disabled={busy !== null || !bucketName} onClick={() => void createBucket()}>
              {t.createBucket}
            </button>
            <label>{t.objectKey}
              <input value={objectKey} onChange={(e) => setObjectKey(e.target.value)} dir="ltr" />
            </label>
            <label>{t.objectFile}
              <input type="file" onChange={(e) => setObjectFile(e.target.files?.[0] ?? null)} />
            </label>
            <button
              type="button"
              className="primary accent"
              disabled={busy !== null || !keyReady || !bucketName || !objectFile}
              onClick={() => void uploadObject()}
            >
              {t.uploadObject}
            </button>
            <h2 className="sectionTitle">{t.myBuckets}</h2>
            {buckets.length === 0 && <p className="note">{t.noBuckets}</p>}
            <ul className="list">
              {buckets.map((bucket) => (
                <li key={String(bucket.name)}>
                  <strong dir="ltr">{String(bucket.name)}</strong>
                  {" · "}{String(bucket.objects)}
                  {" · "}<span dir="ltr">{String(bucket.plainBytes)} B</span>
                </li>
              ))}
            </ul>
            <h2 className="sectionTitle">{t.myObjects}</h2>
            <p className="note">
              {t.challenges}: {storageChallenges.passed ?? 0}/{(storageChallenges.failed ?? 0) + (storageChallenges.expired ?? 0)}
            </p>
            {storageObjects.length === 0 && <p className="note">{t.noObjects}</p>}
            <ul className="list">
              {storageObjects.map((object) => (
                <li key={String(object.id)}>
                  <strong dir="ltr">{String(object.bucket)}/{String(object.key)}</strong>
                  {" · "}<span dir="ltr">{String(object.plainSize)} B</span>
                  {" · "}{t.shardsHealth}: {String(object.shardsStored)}/{String(object.shardsTotal)}
                  {" · "}{t.repairs}: {String(object.repairs)}
                  {" · "}{t.billed}: {String(object.chargePi)}
                  <button
                    type="button"
                    disabled={busy !== null || !keyReady}
                    onClick={() => void downloadObject(String(object.bucket), String(object.key))}
                  >
                    {t.downloadObject}
                  </button>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void deleteStorageObject(String(object.bucket), String(object.key))}
                  >
                    {t.deleteObject}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {tab === "functions" && (
          <div className="panel">
            <h2 className="sectionTitle">{t.catDeployFunction}</h2>
            <p className="note">{t.functionNote}</p>
            {functionPrice !== null && (
              <p className="note">{t.pricePerInvocation}: {functionPrice}</p>
            )}
            <label>{t.functionName}
              <input value={fnName} onChange={(e) => setFnName(e.target.value)} dir="ltr" />
            </label>
            <label>{t.functionMode}
              <select value={fnMode} onChange={(e) => setFnMode(e.target.value)}>
                <option value="fast">{t.modeFast}</option>
                <option value="verified">{t.modeVerified}</option>
              </select>
            </label>
            <label>{t.functionSourceType}
              <select value={fnSourceType} onChange={(e) => setFnSourceType(e.target.value)}>
                <option value="js">JavaScript</option>
                <option value="wasm">WebAssembly (base64)</option>
              </select>
            </label>
            <label>{t.functionSource}
              <textarea value={fnSource} onChange={(e) => setFnSource(e.target.value)} dir="ltr" rows={5} />
            </label>
            <label>{t.fetchAllowlist}
              <input value={fnAllowlist} onChange={(e) => setFnAllowlist(e.target.value)} dir="ltr" />
            </label>
            <button type="button" className="primary accent" disabled={busy !== null} onClick={() => void deployFunction()}>
              {t.deployFunction}
            </button>
            <h2 className="sectionTitle">{t.catMyFunctions}</h2>
            {myFunctions.length === 0 && <p className="note">{t.noFunctions}</p>}
            <label>{t.invokeInput}
              <input value={fnInput} onChange={(e) => setFnInput(e.target.value)} />
            </label>
            <ul className="list">
              {myFunctions.map((fn) => (
                <li key={String(fn.id)}>
                  <strong dir="ltr">{String(fn.name)}</strong>
                  {" · "}{String(fn.mode)}{" · "}{String(fn.sourceType)}
                  {" · "}{String(fn.invocations)}
                  {fn.avgColdStartMs !== null && fn.avgColdStartMs !== undefined
                    ? ` · ${t.coldStart}: ${Number(fn.avgColdStartMs).toFixed(1)}`
                    : ""}
                  <button type="button" disabled={busy !== null} onClick={() => void invokeFn(String(fn.id))}>
                    {t.invoke}
                  </button>
                </li>
              ))}
            </ul>
            <h2 className="sectionTitle">{t.catInvocations}</h2>
            {invocations.length === 0 && <p className="note">{t.noInvocations}</p>}
            <ul className="list">
              {invocations.map((inv) => (
                <li key={String(inv.id)}>
                  <strong dir="ltr">{String(inv.functionName)}</strong>
                  {" · "}{String(inv.status)}
                  {" · "}{t.billed}: {String(inv.chargePi)}
                  {inv.output ? <div dir="auto">{String(inv.output)}</div> : null}
                  {inv.failureReason ? <div className="note">{String(inv.failureReason)}</div> : null}
                </li>
              ))}
            </ul>
          </div>
        )}


        {tab === "sites" && (
          <div className="panel">
            <h2 className="sectionTitle">{t.catPublishSite}</h2>
            <label>
              {t.siteSlug}
              <input
                dir="ltr"
                value={siteSlug}
                onChange={(e) => setSiteSlug(e.target.value.toLowerCase())}
                placeholder="mysite"
              />
            </label>
            <label>
              {t.siteFiles}
              <input
                type="file"
                multiple
                onChange={(e) => setSiteFiles([...(e.target.files ?? [])])}
              />
            </label>
            <button
              type="button"
              className="primary accent"
              disabled={!username || busy !== null || siteFiles.length === 0 || !siteSlug}
              onClick={() => void publishSite()}
            >
              {t.publishSite}
            </button>
            <h2 className="sectionTitle">{t.mySites}</h2>
            {sites.length === 0 ? (
              <p className="note">{t.noSites}</p>
            ) : (
              <ul className="jobList">
                {sites.map((site) => (
                  <li key={String(site.slug)}>
                    <strong dir="ltr">{String(site.slug)}</strong> —{" "}
                    <span dir="ltr">{String(site.assets)} assets · {String(site.bytes)} B</span>
                    <br />
                    <span dir="ltr">/api/cdn/{String(site.slug)}/manifest.json</span>
                    <br />
                    <button
                      type="button"
                      className="primary"
                      disabled={busy !== null}
                      onClick={() => void verifySite(String(site.slug))}
                    >
                      {t.verifySite}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {tab === "network" && (
          <div className="panel"><h2 className="sectionTitle">{t.catNetwork}</h2><div className="statsGrid">
            {statCards.map(([label, value]) => (
              <div key={label} className="statCard">
                <strong dir="ltr">{value ?? "…"}</strong>
                <span>{label}</span>
              </div>
            ))}
          </div>
            <h2 className="sectionTitle">{t.catRegistry}</h2>
            {providers.length === 0 ? (
              <p className="note">{t.noProviders}</p>
            ) : (
              <ul className="jobList">
                {providers.map((provider) => (
                  <li key={String(provider.id)}>
                    <strong dir="ltr">{String(provider.label)}</strong> —{" "}
                    {provider.online ? "online" : "offline"}
                    <br />
                    <span dir="ltr">
                      {t.benchmarkScore}: {String(provider.cpu_score ?? t.unavailable)} ·{" "}
                      {t.cachedAssets}: {String(provider.cached_assets)} ·{" "}
                      {t.reputation}: {String(provider.reputation)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <h2 className="sectionTitle">{t.catFailover}</h2>
            {failoverLog.length === 0 ? (
              <p className="note">{t.noFailover}</p>
            ) : (
              <ul className="jobList">
                {failoverLog.map((entry, index) => (
                  <li key={index}>
                    <span dir="ltr">
                      {String(entry.service)} · {String(entry.eventType)}
                      {entry.entityId ? ` · ${String(entry.entityId).slice(0, 18)}` : ""}
                      {` · ${String(entry.createdAt ?? "")}`}
                    </span>
                    {entry.detail && typeof entry.detail === "object" && Object.keys(entry.detail as object).length > 0 ? (
                      <>
                        <br />
                        <span dir="ltr">{JSON.stringify(entry.detail)}</span>
                      </>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
            <h2 className="sectionTitle">{t.catPlacement}</h2>
            {placementLog.length === 0 ? (
              <p className="note">{t.noPlacement}</p>
            ) : (
              <ul className="jobList">
                {placementLog.map((entry, index) => (
                  <li key={index}>
                    <span dir="ltr">
                      {String(entry.server_name ?? "?")} · {String(entry.decision)}
                      {entry.provider_label ? ` · ${String(entry.provider_label)}` : ""}
                      {entry.score !== null && entry.score !== undefined ? ` · score ${String(entry.score)}` : ""}
                      {entry.reason ? ` · ${String(entry.reason)}` : ""}
                    </span>
                    {entry.breakdown && typeof entry.breakdown === "object" && Object.keys(entry.breakdown as object).length > 0 ? (
                      <>
                        <br />
                        <span dir="ltr">{JSON.stringify(entry.breakdown)}</span>
                      </>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {tab === "compute" && (
          <div className="panel">
            <h2 className="sectionTitle">{t.catTasks}</h2>
            <p className="note">{t.computeNote}</p>
            <div className="chips" role="radiogroup" aria-label={t.taskType}>
              {([
                ["word_count", t.wordCount],
                ["sha256_lines", t.shaLines],
                ["image_resize", t.imageResize],
                ["image_compress", t.imageCompress],
                ["text_transform", t.textTransform],
                ["data_convert", t.dataConvert],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="radio"
                  aria-checked={taskType === key}
                  className={taskType === key ? "chip active" : "chip"}
                  onClick={() => {
                    setTaskType(key);
                    if (key === "text_transform") setOperation("uppercase");
                    if (key === "data_convert") setOperation("base64_encode");
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            {(taskType === "text_transform" || taskType === "data_convert") && (
              <div className="chips" role="radiogroup" aria-label={t.operation}>
                {(taskType === "text_transform"
                  ? ["uppercase", "lowercase", "trim_lines", "sort_lines"]
                  : ["base64_encode", "base64_decode", "hex_encode", "csv_to_json"]
                ).map((op) => (
                  <button
                    key={op}
                    type="button"
                    role="radio"
                    aria-checked={operation === op}
                    className={operation === op ? "chip active" : "chip"}
                    onClick={() => setOperation(op)}
                  >
                    <span dir="ltr">{op}</span>
                  </button>
                ))}
              </div>
            )}
            {taskType === "image_resize" || taskType === "image_compress" ? (
              <>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => onImageFile(e.target.files?.[0])}
                />
                {taskType === "image_compress" && (
                  <label>
                    {t.colorLevels}
                    <input
                      type="number"
                      min={4}
                      max={64}
                      value={colorLevels}
                      onChange={(e) => setColorLevels(Number(e.target.value))}
                    />
                  </label>
                )}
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
              {t.createBalance}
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
                    {(job.refund_pi ?? 0) > 0 && (
                      <>
                        {" "}— {t.refunded}: <span dir="ltr">{job.refund_pi} Pi</span>
                      </>
                    )}
                    <div
                      className="progressBar"
                      role="progressbar"
                      aria-valuenow={job.progressPercent ?? 0}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-label={t.progress}
                    >
                      <span style={{ width: `${job.progressPercent ?? 0}%` }} />
                    </div>
                    <span dir="ltr">
                      {t.progress}: {job.acceptedMicros ?? 0}/{job.totalMicros ?? 0}
                      {` (${job.progressPercent ?? 0}%)`}
                    </span>
                    {job.result != null && (
                      <pre dir="ltr">{JSON.stringify(job.result, null, 2)}</pre>
                    )}
                    {(job.status === "completed" || job.status === "failed") && (
                      <>
                        <br />
                        <button
                          type="button"
                          className="primary"
                          onClick={() => void downloadJobResult(job.id)}
                        >
                          {t.downloadResult}
                        </button>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {tab === "servers" && (
          <div className="panel">
            <h2 className="sectionTitle">{t.catContainers}</h2>
            <p className="note">{t.serverNote}</p>
            {serverPlans.length === 0 ? (
              <p className="note">{t.p3Migration}</p>
            ) : (
              <>
                <label>
                  {t.serverName}
                  <input value={serverName} onChange={(e) => setServerName(e.target.value)} dir="ltr" />
                </label>
                <div className="chips" role="radiogroup" aria-label={t.sourceType}>
                  {([
                    ["image", t.sourceImage],
                    ["dockerfile", t.sourceDockerfile],
                    ["git", t.sourceGit],
                  ] as const).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      role="radio"
                      aria-checked={sourceType === key}
                      className={sourceType === key ? "chip active" : "chip"}
                      onClick={() => setSourceType(key)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <label>
                  {t.sourceRef}
                  <textarea value={sourceRef} onChange={(e) => setSourceRef(e.target.value)} dir="ltr" rows={sourceType === "dockerfile" ? 6 : 2} />
                </label>
                <div className="chips" role="radiogroup" aria-label={t.plan}>
                  {serverPlans.map((plan) => (
                    <button
                      key={String(plan.id)}
                      type="button"
                      role="radio"
                      aria-checked={planId === String(plan.id)}
                      className={planId === String(plan.id) ? "chip active" : "chip"}
                      onClick={() => setPlanId(String(plan.id))}
                    >
                      <span dir="ltr">
                        {String(plan.id)} · {String(plan.cpuCores)} CPU · {String(plan.ramMb)}MB · {String(plan.pricePerHourPi)} Pi/h
                      </span>
                    </button>
                  ))}
                </div>
                <label>
                  {t.envVars}
                  <textarea value={envText} onChange={(e) => setEnvText(e.target.value)} dir="ltr" rows={2} />
                </label>
                <button
                  type="button"
                  className="primary accent"
                  disabled={!username || busy !== null || !serverName || !sourceRef}
                  onClick={() => void createContainerServer()}
                >
                  {t.deployServer}
                </button>
              </>
            )}
            <h2 className="sectionTitle">{t.catMyServers}</h2>
            {myServers.length === 0 ? (
              <p className="note">{t.noServers}</p>
            ) : (
              <ul className="jobList">
                {myServers.map((server) => (
                  <li key={String(server.id)}>
                    <strong dir="ltr">{String(server.name)}</strong> —{" "}
                    <span dir="ltr">
                      {String(server.status)} · {String(server.plan_id)} · {t.billed}: {String(server.total_billed_pi)} Pi
                    </span>
                    <br />
                    <span dir="ltr">
                      {String(server.provider_label ?? t.unavailable)}
                      {server.provider_region ? ` · ${String(server.provider_region)}` : ""}
                      {` · restarts ${String(server.restart_count)}`}
                    </span>
                    {typeof server.last_logs === "string" && server.last_logs ? (
                      <pre dir="ltr">{String(server.last_logs).slice(-1000)}</pre>
                    ) : null}
                    <br />
                    <button type="button" className="primary" onClick={() => void containerServerAction(String(server.id), "stop")}>
                      {t.stopServer}
                    </button>{" "}
                    <button type="button" className="primary" onClick={() => void containerServerAction(String(server.id), "redeploy")}>
                      {t.startServer}
                    </button>{" "}
                    <button type="button" className="primary" onClick={() => void containerServerAction(String(server.id), "delete")}>
                      {t.deleteServer}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <h2 className="sectionTitle">{t.catRent}</h2>
            <p className="note">{t.escrowNote}</p>
            <div className="chips" role="radiogroup" aria-label={t.duration}>
              {[5, 15, 30, 60].map((minutes) => (
                <button
                  key={minutes}
                  type="button"
                  role="radio"
                  aria-checked={rentalDuration === minutes}
                  className={rentalDuration === minutes ? "chip active" : "chip"}
                  onClick={() => setRentalDuration(minutes)}
                >
                  <span dir="ltr">{minutes}</span> {t.duration}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="primary accent"
              disabled={!username || busy !== null || availableNodes.length === 0}
              onClick={() => void createRental()}
            >
              {t.autoRent}
            </button>
            <h2 className="sectionTitle">{t.catAvailable}</h2>
            {availableNodes.length === 0 ? (
              <p className="note">{t.noNodes}</p>
            ) : (
              <ul className="jobList">
                {availableNodes.map((node) => (
                  <li key={node.nodeId}>
                    <strong dir="ltr">
                      @{node.username ?? node.label}
                    </strong>{" "}
                    — <span dir="ltr">{node.pricePerMinute} {t.perMinute}</span>
                    <br />
                    <span dir="ltr">
                      {node.capabilities.cpuCores ?? t.unavailable} {t.cores} ·{" "}
                      {node.capabilities.deviceMemoryGb ?? t.unavailable} {t.memory} ·{" "}
                      {t.connection}: {node.capabilities.connectionType ?? t.unavailable}
                      {node.capabilities.downlinkMbps !== null &&
                        ` ${node.capabilities.downlinkMbps} Mbps`}
                      {" · "}
                      {t.platform}: {node.capabilities.platform ?? t.unavailable}
                    </span>
                    <br />
                    {t.reputation}: <span dir="ltr">{node.performance.reputation}</span>
                    {" · "}
                    {t.done}: <span dir="ltr">{node.performance.tasksDone}</span>
                    <br />
                    <button
                      type="button"
                      className="primary"
                      disabled={!username || busy !== null}
                      onClick={() => void createRental(node.nodeId)}
                    >
                      {t.rentThis} —{" "}
                      <span dir="ltr">
                        {(node.pricePerMinute * rentalDuration).toFixed(4)} Pi
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <h2 className="sectionTitle">{t.catMyRentals}</h2>
            {rentals.length === 0 ? (
              <p className="note">{t.noRentals}</p>
            ) : (
              <ul className="jobList">
                {rentals.map((rental) => (
                  <li key={rental.id}>
                    <span dir="ltr">
                      @{rental.worker_username ?? "?"} · {rental.status} ·{" "}
                      {rental.escrow_status}
                    </span>
                    <br />
                    <span dir="ltr">
                      {rental.duration_minutes} min · {rental.total_price} Pi · ♥{" "}
                      {rental.heartbeats} · ✓ {rental.verified_chunks}
                    </span>
                    {(rental.status === "active" ||
                      rental.status === "pending_payment") &&
                      rental.role === "requester" && (
                        <>
                          <br />
                          <button
                            type="button"
                            className="primary"
                            onClick={() => void cancelRental(rental.id)}
                          >
                            {t.cancelRental}
                          </button>
                        </>
                      )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {tab === "provider" && (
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
            <h2 className="sectionTitle">{t.mySpecs}</h2>
            <p dir="ltr">
              {mySpecs
                ? `${mySpecs.cpuCores ?? t.unavailable} ${t.cores} · ${mySpecs.deviceMemoryGb ?? t.unavailable} ${t.memory} · ${mySpecs.connectionType ?? t.unavailable} · ${mySpecs.platform ?? t.unavailable}`
                : t.unavailable}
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

            <h2 className="sectionTitle">{t.catAgent}</h2>
            <p className="note">{t.installNote}</p>
            <button
              type="button"
              className="primary accent"
              disabled={!username || busy !== null}
              onClick={() => void createPairing()}
            >
              {t.pairingCode}
            </button>
            {pairing && (
              <pre dir="ltr">{`LINKO_PAIRING_CODE=${pairing} sh -c "$(curl -fsSL https://linko-testnet.vercel.app/agent/install.sh)"`}</pre>
            )}
            {myProviders.length > 0 && (
              <ul className="jobList">
                {myProviders.map((provider) => (
                  <li key={String(provider.id)}>
                    <strong dir="ltr">{String(provider.label)}</strong> —{" "}
                    {provider.online ? "online" : "offline"} ·{" "}
                    <span dir="ltr">
                      {t.benchmarkScore}: {String(provider.cpu_score ?? t.unavailable)} ·{" "}
                      {t.cachedAssets}: {String(provider.cached_assets)}
                    </span>
                  </li>
                ))}
              </ul>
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
