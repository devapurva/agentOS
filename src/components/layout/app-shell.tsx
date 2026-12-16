"use client";

import {
    useEffect,
    useState,
    useSyncExternalStore,
    type ReactNode,
} from "react";
import { AppHeader } from "@/components/layout/app-header";
import { AppSidebar } from "@/components/layout/app-sidebar";
import { MobileNavigation } from "@/components/layout/mobile-navigation";
import { WorkspaceSearch } from "@/components/shared/workspace-search";
import { AppShellContext } from "@/components/layout/app-shell-context";

type ThemeMode = "system" | "light" | "dark";
const THEME_STORAGE_KEY = "agentos-theme";

type AppShellProps = {
    children: ReactNode;
};

function getStoredTheme(): ThemeMode {
    const storedTheme = window.localStorage.getItem(THEME_STORAGE_KEY);
    return storedTheme === "light" ||
        storedTheme === "dark" ||
        storedTheme === "system"
        ? storedTheme
        : "system";
}

function subscribeToTheme(callback: () => void) {
    window.addEventListener("storage", callback);
    window.addEventListener("agentos-theme-change", callback);
    return () => {
        window.removeEventListener("storage", callback);
        window.removeEventListener("agentos-theme-change", callback);
    };
}

function getServerTheme(): ThemeMode {
    return "system";
}

export function AppShell({ children }: AppShellProps) {
    const [activePage, setActivePage] = useState("Overview");
    const [mobileNavigationOpen, setMobileNavigationOpen] = useState(false);
    const [searchOpen, setSearchOpen] = useState(false);
    const [noticeOpen, setNoticeOpen] = useState(false);
    const [accountOpen, setAccountOpen] = useState<"sidebar" | "header" | null>(
        null,
    );
    const themeMode = useSyncExternalStore(
        subscribeToTheme,
        getStoredTheme,
        getServerTheme,
    );
    const [systemDark, setSystemDark] = useState(false);
    const isDark =
        themeMode === "dark" || (themeMode === "system" && systemDark);

    useEffect(() => {
        const colorScheme = window.matchMedia("(prefers-color-scheme: dark)");
        const updateSystemAppearance = () => setSystemDark(colorScheme.matches);
        updateSystemAppearance();
        colorScheme.addEventListener("change", updateSystemAppearance);
        return () =>
            colorScheme.removeEventListener("change", updateSystemAppearance);
    }, []);

    const setThemeMode = (nextTheme: ThemeMode) => {
        window.localStorage.setItem(THEME_STORAGE_KEY, nextTheme);
        window.dispatchEvent(new Event("agentos-theme-change"));
    };

    useEffect(() => {
        const root = document.documentElement;
        root.classList.toggle("dark", isDark);
        if (themeMode === "system") {
            delete root.dataset.theme;
            root.style.colorScheme = "";
        } else {
            root.dataset.theme = themeMode;
            root.style.colorScheme = themeMode;
        }
    }, [isDark, themeMode]);

    const selectAccountItem = (page: string) => {
        if (page !== "Log out") setActivePage(page);
        setAccountOpen(null);
    };

    const sidebar = (placement: "desktop" | "mobile") => (
        <AppSidebar
            activePage={activePage}
            onNavigate={setActivePage}
            onClose={
                placement === "mobile"
                    ? () => setMobileNavigationOpen(false)
                    : undefined
            }
            accountOpen={accountOpen === "sidebar"}
            onAccountToggle={() =>
                setAccountOpen(accountOpen === "sidebar" ? null : "sidebar")
            }
            onAccountSelect={selectAccountItem}
            isDark={isDark}
            onThemeToggle={() => setThemeMode(isDark ? "light" : "dark")}
        />
    );

    return (
        <AppShellContext.Provider
            value={{ activePage, navigate: setActivePage }}
        >
            <div className="min-h-screen bg-background text-foreground">
                <div className="flex min-h-screen">
                    <div className="hidden md:block">{sidebar("desktop")}</div>
                    <MobileNavigation
                        open={mobileNavigationOpen}
                        onClose={() => setMobileNavigationOpen(false)}
                    >
                        {sidebar("mobile")}
                    </MobileNavigation>
                    <div className="min-w-0 flex-1">
                        <AppHeader
                            activePage={activePage}
                            mobileNavigationOpen={mobileNavigationOpen}
                            onOpenMobileNavigation={() =>
                                setMobileNavigationOpen(true)
                            }
                            searchOpen={searchOpen}
                            onToggleSearch={() =>
                                setSearchOpen((open) => !open)
                            }
                            noticeOpen={noticeOpen}
                            onToggleNotice={() =>
                                setNoticeOpen((open) => !open)
                            }
                            accountOpen={accountOpen === "header"}
                            onToggleAccount={() =>
                                setAccountOpen(
                                    accountOpen === "header" ? null : "header",
                                )
                            }
                            onAccountSelect={selectAccountItem}
                            isDark={isDark}
                            onThemeToggle={() =>
                                setThemeMode(isDark ? "light" : "dark")
                            }
                        />
                        {searchOpen && (
                            <WorkspaceSearch
                                onClose={() => setSearchOpen(false)}
                            />
                        )}
                        <main className="mx-auto max-w-5xl px-5 pb-16 pt-9 sm:px-8 sm:pt-11 lg:px-10">
                            {children}
                        </main>
                    </div>
                </div>
            </div>
        </AppShellContext.Provider>
    );
}
