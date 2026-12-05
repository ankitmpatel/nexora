import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import { Geist, Geist_Mono } from "next/font/google";
import { NavRail } from "@/components/NavRail";
import { getCurrentUser } from "@/lib/auth/dal";
import { THEME_COLOR, THEME_COOKIE, parseTheme } from "@/lib/theme";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: { default: "Nexora", template: "%s · Nexora" },
  description: "Orchestrate Intelligence. Build AI agents with visual workflows.",
  applicationName: "Nexora",
};

const readTheme = async () => parseTheme((await cookies()).get(THEME_COOKIE)?.value);

export async function generateViewport(): Promise<Viewport> {
  const theme = await readTheme();
  return { themeColor: THEME_COLOR[theme], colorScheme: theme };
}

export default async function RootLayout({ children }: LayoutProps<"/">) {
  // Only for showing the nav rail; each page does its own auth check.
  const [user, theme] = await Promise.all([getCurrentUser(), readTheme()]);
  return (
    <html lang="en" data-theme={theme} className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`} suppressHydrationWarning>
      <body className="flex h-full overflow-hidden" suppressHydrationWarning>
        {user && <NavRail user={{ name: user.name, email: user.email }} theme={theme} />}
        <main className="min-w-0 flex-1 overflow-y-auto">{children}</main>
      </body>
    </html>
  );
}
