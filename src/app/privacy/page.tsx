// صفحة سياسة الخصوصية المطلوبة لقائمة نظام Pi البيئي
export default function PrivacyPage() {
  return (
    <main dir="rtl" lang="ar" style={{ maxWidth: 720, margin: "0 auto", padding: 24, lineHeight: 1.9 }}>
      <h1>سياسة خصوصية linko</h1>
      <p>
        linko شبكة توجيه حوسبة لامركزية على Pi Network. نجمع فقط ما يلزم
        لتشغيل الخدمة: اسم مستخدم Pi ومعرّفه بعد المصادقة عبر Pi، وسجلات
        المدفوعات اللازمة لإتمام الدفع والتحقق منه.
      </p>
      <p>
        لا نطلب أبدًا عبارة مرور محفظة Pi ولا المفتاح الخاص، ولا نبيع
        البيانات الشخصية. تُحفظ البيانات في قاعدة بيانات التطبيق وتُستخدم
        فقط لتشغيل linko وتحسينه والامتثال لمتطلبات Pi Network.
      </p>
      <p dir="ltr" lang="en">
        linko is a decentralized compute routing network on Pi Network. We
        collect only what is needed to operate the service: your Pi username
        and user ID after Pi authentication, and payment records required to
        process and verify payments. We never ask for your Pi Wallet
        passphrase or private key, and we do not sell personal data.
      </p>
    </main>
  );
}
