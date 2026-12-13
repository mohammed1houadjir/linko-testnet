import type { Metadata, Viewport } from "next";
import Script from "next/script";
import type { ReactNode } from "react";
import "./globals.css";

// بيانات وصف التطبيق كما حددها صاحب المشروع
export const metadata: Metadata = {
  title: "linko — Decentralized Cloud, All in One",
  description:
    "Servers, functions, sites, storage and compute on community nodes. Pay in Pi. Fully automated.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#070b14",
};

// الهيكل العام عربي RTL افتراضيًا
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ar" dir="rtl">
      <head>
        {/* تحميل Pi SDK الرسمي مبكرًا كما توصي وثائق Pi حتى يتصل بجسر Pi Browser */}
        <Script src="https://sdk.minepi.com/pi-sdk.js" strategy="beforeInteractive" />
        {/* تهيئة فورية عند تحميل الصفحة كما توصي وثائق Pi */}
        <Script id="pi-init" strategy="beforeInteractive">
          {`if (window.Pi) { window.__piInit = window.Pi.init({ version: "2.0", sandbox: ${process.env.NEXT_PUBLIC_PI_SANDBOX === "true"} }); }`}
        </Script>
      </head>
      <body>{children}</body>
    </html>
  );
}
