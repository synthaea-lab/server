import type { Metadata, Viewport } from "next";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import "./globals.css";

/** Absolute links in the social card need the console's own address; unset, Next falls back to localhost. */
function siteUrl(): URL | undefined {
  try {
    return process.env.NEXTAUTH_URL ? new URL(process.env.NEXTAUTH_URL) : undefined;
  } catch {
    return undefined;
  }
}

export const metadata: Metadata = {
  metadataBase: siteUrl(),
  title: { default: "Synthaea", template: "%s · Synthaea" },
  description: "Open endpoint detection and response: on-device detection for Windows and Linux, and one console for the fleet.",
  applicationName: "Synthaea",
  openGraph: { type: "website", siteName: "Synthaea" },
  twitter: { card: "summary_large_image" },
  // The console is behind a sign-in: nothing of it belongs in a search index.
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#09090D" },
    { media: "(prefers-color-scheme: light)", color: "#FAFAFB" },
  ],
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body className="font-sans antialiased">{children}</body>
    </html>
  );
}
