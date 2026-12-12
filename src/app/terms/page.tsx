// صفحة شروط الخدمة المطلوبة لقائمة نظام Pi البيئي
export default function TermsPage() {
  return (
    <main dir="rtl" lang="ar" style={{ maxWidth: 720, margin: "0 auto", padding: 24, lineHeight: 1.9 }}>
      <h1>شروط خدمة linko</h1>
      <p>
        باستخدامك linko توافق على استخدامه داخل Pi Browser وفق قواعد Pi
        Network، وعلى أن المدفوعات تتم بـ Pi عبر قنوات Pi الرسمية فقط.
      </p>
      <p>
        لا تشارك عبارة مرور محفظتك مع أي شخص أو موقع، فهي لا تُدخل إلا في
        محفظة Pi الرسمية. الخدمة في مرحلة اختبار على Pi Testnet، وقد تتغير
        الميزات أو تتوقف مؤقتًا أثناء التطوير.
      </p>
      <p dir="ltr" lang="en">
        By using linko you agree to use it inside Pi Browser under Pi Network
        rules, with payments made in Pi through official Pi channels only.
        Never share your wallet passphrase; it belongs only in the official
        Pi Wallet. The service is in testing on Pi Testnet and features may
        change or pause during development.
      </p>
    </main>
  );
}
