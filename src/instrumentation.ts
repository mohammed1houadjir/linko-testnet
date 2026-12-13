// تسوية عند إقلاع الخادم: دفعات A2U غير المكتملة وP7، دون حجب بدء التطبيق
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  try {
    const [{ getPool }, { settleP7 }] = await Promise.all([
      import("./lib/db"),
      import("./lib/p7-service"),
    ]);
    const db = getPool();
    if (db) void settleP7(db, true).catch(() => undefined);
  } catch {
    // فشل تسوية الإقلاع لا يمنع التطبيق؛ cron وقراءة اللوحة يعيدان المحاولة
  }
}
