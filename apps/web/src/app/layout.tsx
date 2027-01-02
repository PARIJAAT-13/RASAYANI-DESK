import type { Metadata } from 'next';
import { JetBrains_Mono, Plus_Jakarta_Sans } from 'next/font/google';
import './globals.css';

const plusJakartaSans = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-sans',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500'],
  variable: '--font-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'Rasayani Desk — Clinic Operations & WhatsApp Workspace',
  description:
    'WhatsApp-native clinic operations, AI receptionist & ledger workspace for Rasayani Ayurveda, Hyderabad',
  icons: {
    icon: '/rasayani-logo.png',
    apple: '/rasayani-logo.png',
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${plusJakartaSans.variable} ${jetbrainsMono.variable}`}
    >
      <body className="font-sans bg-[var(--surface-page)] text-[var(--ink-primary)] antialiased overflow-hidden">
        {children}
      </body>
    </html>
  );
}
