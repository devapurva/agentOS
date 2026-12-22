import type { Metadata } from "next";
import "./globals.css";
import { Geist, Geist_Mono } from "next/font/google";
import { cn } from "@/lib/utils";

const geist = Geist({ subsets: ["latin"], variable: "--font-geist-sans" });
const geistMono = Geist_Mono({
    subsets: ["latin"],
    variable: "--font-geist-mono",
});

export const metadata: Metadata = {
    title: "AgentOS — AI Agent Operations Studio",
    description:
        "A workspace for creating, configuring, executing, and monitoring AI agents.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
    return (
        <html
            lang="en"
            className={cn("font-sans", geist.variable, geistMono.variable)}
            suppressHydrationWarning
        >
            <head>
                <script
                    dangerouslySetInnerHTML={{
                        __html: `
try {
  var theme = localStorage.getItem("agentos-theme");
  var root = document.documentElement;
  if (theme === "dark" || theme === "light") {
    root.dataset.theme = theme;
    root.classList.toggle("dark", theme === "dark");
    root.style.colorScheme = theme;
  } else {
    delete root.dataset.theme;
    var systemDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    root.classList.toggle("dark", systemDark);
    root.style.colorScheme = systemDark ? "dark" : "light";
  }
} catch (_) {}
`,
                    }}
                />
            </head>
            <body>{children}</body>
        </html>
    );
}
