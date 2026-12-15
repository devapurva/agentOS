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
        >
            <body>{children}</body>
        </html>
    );
}
