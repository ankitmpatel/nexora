import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { NavRail } from "@/components/NavRail";
import { getCurrentUser } from "@/lib/auth/dal";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "AgentFlow",
  description: "Build AI agents with visual LangGraph workflows",
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  // Only for showing the nav rail; each page does its own auth check.
  const user = await getCurrentUser();
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`} suppressHydrationWarning>
      <body className="flex h-full overflow-hidden" suppressHydrationWarning>
        {user && <NavRail user={{ name: user.name, email: user.email }} />}
        <main className="min-w-0 flex-1 overflow-y-auto">{children}</main>
      </body>
    </html>
  );
}
