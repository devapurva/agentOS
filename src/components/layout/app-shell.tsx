"use client";

import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
    useSyncExternalStore,
    Suspense,
    type ReactNode,
} from "react";
import { usePathname, useRouter } from "next/navigation";
import { AppHeader } from "@/components/layout/app-header";
import { AppSidebar } from "@/components/layout/app-sidebar";
import { MobileNavigation } from "@/components/layout/mobile-navigation";
import { WorkspaceSearch } from "@/components/shared/workspace-search";
import {
    AppShellContext,
    type ThemeMode,
} from "@/components/layout/app-shell-context";
import { useAgents } from "@/features/agents/agents-context";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import type { NotificationState } from "@/features/activity/notifications-data";
import type { AccountIdentity } from "@/types/auth";
import type { User } from "@supabase/supabase-js";

const THEME_STORAGE_KEY = "agentos-theme";
let fallbackThemeMode: ThemeMode = "system";
let themeStorageUnavailable = false;

type AppShellProps = {
    identity: AccountIdentity;
    notifications: NotificationState;
    children: ReactNode;
};

type IdentityState = {
    serverIdentity: AccountIdentity;
    currentIdentity: AccountIdentity;
};

function areIdentitiesEqual(
    first: AccountIdentity,
    second: AccountIdentity,
) {
    return (
        first.userId === second.userId &&
        first.displayName === second.displayName &&
        first.email === second.email
    );
}

function getIdentityFromUser(user: User): AccountIdentity {
    const metadataDisplayName = user.user_metadata?.display_name;
    const emailName = user.email
        ?.split("@", 1)[0]
        .split("+", 1)[0]
        .replace(/[._-]+/g, " ")
        .trim()
        .replace(/\b[a-z]/g, (letter) => letter.toUpperCase());

    return {
        userId: user.id,
        displayName:
            (typeof metadataDisplayName === "string"
                ? metadataDisplayName.trim()
                : "") ||
            emailName ||
            "AgentOS user",
        email: user.email ?? null,
    };
}

function getSignedOutIdentity(): AccountIdentity {
    return {
        userId: null,
        displayName: "AgentOS user",
        email: null,
    };
}

function getStoredTheme(): ThemeMode {
    if (themeStorageUnavailable) return fallbackThemeMode;

    try {
        const storedTheme = window.localStorage.getItem(THEME_STORAGE_KEY);
        return storedTheme === "light" ||
            storedTheme === "dark" ||
            storedTheme === "system"
            ? storedTheme
            : "system";
    } catch {
        themeStorageUnavailable = true;
        return fallbackThemeMode;
    }
}

function subscribeToTheme(callback: () => void) {
    const handleStorage = () => {
        themeStorageUnavailable = false;
        callback();
    };
    window.addEventListener("storage", handleStorage);
    window.addEventListener("agentos-theme-change", callback);
    return () => {
        window.removeEventListener("storage", handleStorage);
        window.removeEventListener("agentos-theme-change", callback);
    };
}

function getServerTheme(): ThemeMode {
    return "system";
}

function subscribeToSystemTheme(callback: () => void) {
    const colorScheme = window.matchMedia("(prefers-color-scheme: dark)");
    colorScheme.addEventListener("change", callback);
    return () => colorScheme.removeEventListener("change", callback);
}

function getSystemTheme(): boolean {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function getServerSystemTheme(): boolean {
    return false;
}

function RoutePageSync({
    onNavigate,
    onRouteChange,
}: {
    onNavigate: (page: string) => void;
    onRouteChange: () => void;
}) {
    const pathname = usePathname();

    useEffect(() => {
        if (pathname.startsWith("/agents")) {
            onNavigate("Agents");
        } else if (pathname.startsWith("/workflows")) {
            onNavigate("Workflows");
        } else if (pathname === "/dashboard") {
            onNavigate("Overview");
        } else if (pathname.startsWith("/executions")) {
            onNavigate("Executions");
        } else if (pathname.startsWith("/analytics")) {
            onNavigate("Analytics");
        } else if (pathname === "/templates") {
            onNavigate("Templates");
        } else if (pathname === "/settings") {
            onNavigate("Settings");
        }
    }, [onNavigate, pathname]);

    useEffect(() => {
        onRouteChange();
    }, [onRouteChange, pathname]);

    return null;
}

export function AppShell({
    identity,
    notifications,
    children,
}: AppShellProps) {
    const [selectedPage, setSelectedPage] = useState("Overview");
    const [identityState, setIdentityState] = useState<IdentityState>(() => ({
        serverIdentity: identity,
        currentIdentity: identity,
    }));
    let currentIdentity = identityState.currentIdentity;
    if (!areIdentitiesEqual(identityState.serverIdentity, identity)) {
        currentIdentity = identity;
        setIdentityState({
            serverIdentity: identity,
            currentIdentity: identity,
        });
    }
    const currentIdentityRef = useRef(currentIdentity);
    const serverIdentityRef = useRef(identity);
    const identityRequestVersionRef = useRef(0);
    useLayoutEffect(() => {
        if (!areIdentitiesEqual(serverIdentityRef.current, identity)) {
            serverIdentityRef.current = identity;
            identityRequestVersionRef.current += 1;
        }
        currentIdentityRef.current = currentIdentity;
    }, [
        currentIdentity,
        identity,
        identity.displayName,
        identity.email,
        identity.userId,
    ]);
    const { agents, isHydrationReady } = useAgents();
    const router = useRouter();
    const activePage = selectedPage;
    const [mobileNavigationOpen, setMobileNavigationOpen] = useState(false);
    const [searchOpen, setSearchOpen] = useState(false);
    const [noticeOpen, setNoticeOpen] = useState(false);
    const [accountOpen, setAccountOpen] = useState<"sidebar" | "header" | null>(
        null,
    );
    const [isLoggingOut, setIsLoggingOut] = useState(false);
    const [logoutError, setLogoutError] = useState("");
    const themeMode = useSyncExternalStore(
        subscribeToTheme,
        getStoredTheme,
        getServerTheme,
    );
    const systemDark = useSyncExternalStore(
        subscribeToSystemTheme,
        getSystemTheme,
        getServerSystemTheme,
    );
    const isDark =
        themeMode === "dark" || (themeMode === "system" && systemDark);

    const closeOverlays = useCallback(() => {
        setMobileNavigationOpen(false);
        setSearchOpen(false);
        setNoticeOpen(false);
        setAccountOpen(null);
    }, []);

    useEffect(() => {
        const supabase = createSupabaseBrowserClient();
        let refreshTimer: ReturnType<typeof setTimeout> | undefined;
        const {
            data: { subscription },
        } = supabase.auth.onAuthStateChange((event, session) => {
            closeOverlays();

            const user =
                event === "SIGNED_OUT" ? null : session?.user ?? null;
            const nextUserId = user?.id ?? null;
            const identityChanged =
                nextUserId !== currentIdentityRef.current.userId;
            if (!identityChanged && event !== "USER_UPDATED") return;

            const requestVersion = ++identityRequestVersionRef.current;
            const fallbackIdentity = user
                ? getIdentityFromUser(user)
                : getSignedOutIdentity();
            const nextIdentity =
                user &&
                !identityChanged &&
                event === "USER_UPDATED"
                    ? {
                          ...fallbackIdentity,
                          displayName:
                              currentIdentityRef.current.displayName,
                      }
                    : fallbackIdentity;

            currentIdentityRef.current = nextIdentity;
            setIdentityState((current) => ({
                ...current,
                currentIdentity: nextIdentity,
            }));

            if (refreshTimer) clearTimeout(refreshTimer);
            if (!user) return;

            const expectedUserId = user.id;
            refreshTimer = setTimeout(() => {
                void (async () => {
                    const { data: profile, error } = await supabase
                        .from("profiles")
                        .select("display_name")
                        .eq("id", expectedUserId)
                        .maybeSingle()
                        .overrideTypes<
                            { display_name: string | null },
                            { merge: false }
                        >();

                    if (error) {
                        throw new Error(
                            `Could not refresh your profile: ${error.message}`,
                        );
                    }
                    if (
                        requestVersion !==
                            identityRequestVersionRef.current ||
                        currentIdentityRef.current.userId !== expectedUserId
                    ) {
                        return;
                    }

                    const profileDisplayName =
                        profile?.display_name?.trim();
                    const refreshedIdentity = {
                        ...fallbackIdentity,
                        displayName:
                            profileDisplayName ||
                            fallbackIdentity.displayName,
                    };
                    currentIdentityRef.current = refreshedIdentity;
                    setIdentityState((current) => ({
                        ...current,
                        currentIdentity: refreshedIdentity,
                    }));
                })().catch((error: unknown) => {
                    if (
                        requestVersion ===
                            identityRequestVersionRef.current &&
                        currentIdentityRef.current.userId === expectedUserId
                    ) {
                        console.error(
                            "Unable to refresh the authenticated profile.",
                            error,
                        );
                    }
                });
            }, 0);
        });

        return () => {
            identityRequestVersionRef.current += 1;
            if (refreshTimer) clearTimeout(refreshTimer);
            subscription.unsubscribe();
        };
    }, [closeOverlays]);

    useEffect(() => {
        window.addEventListener("resize", closeOverlays);
        return () => window.removeEventListener("resize", closeOverlays);
    }, [closeOverlays]);

    useEffect(() => {
        if (
            !mobileNavigationOpen &&
            !searchOpen &&
            !noticeOpen &&
            accountOpen === null
        ) {
            return;
        }

        const closeOverlaysOnEscape = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            setMobileNavigationOpen(false);
            setSearchOpen(false);
            setNoticeOpen(false);
            setAccountOpen(null);
        };

        document.addEventListener("keydown", closeOverlaysOnEscape);
        return () =>
            document.removeEventListener("keydown", closeOverlaysOnEscape);
    }, [accountOpen, mobileNavigationOpen, noticeOpen, searchOpen]);

    const setThemeMode = (nextTheme: ThemeMode) => {
        fallbackThemeMode = nextTheme;
        try {
            window.localStorage.setItem(THEME_STORAGE_KEY, nextTheme);
            themeStorageUnavailable = false;
        } catch (error) {
            themeStorageUnavailable = true;
            console.error("Unable to persist the theme preference.", error);
        }
        window.dispatchEvent(new Event("agentos-theme-change"));
    };

    const toggleAccount = (placement: "sidebar" | "header") => {
        setAccountOpen((current) => (current === placement ? null : placement));
        setNoticeOpen(false);
        setSearchOpen(false);
    };

    const toggleNotice = () => {
        if (noticeOpen) {
            setNoticeOpen(false);
            return;
        }
        setNoticeOpen(true);
        setAccountOpen(null);
        setSearchOpen(false);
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

    const navigateToPage = (page: string) => {
        if (page === "Agents") {
            setSelectedPage(page);
            router.push("/agents");
        } else if (page === "Workflows") {
            setSelectedPage(page);
            router.push("/workflows");
        } else if (page === "Overview") {
            setSelectedPage(page);
            router.push("/dashboard");
        } else if (page === "Executions") {
            setSelectedPage(page);
            router.push("/executions");
        } else if (page === "Analytics") {
            setSelectedPage(page);
            router.push("/analytics");
        } else if (page === "Templates") {
            setSelectedPage(page);
            router.push("/templates");
        } else if (page === "Settings") {
            setSelectedPage(page);
            router.push("/settings");
        } else {
            setSelectedPage(page);
        }
    };

    const selectAccountItem = (page: string) => {
        if (page === "Settings" || page === "Personalization") {
            navigateToPage("Settings");
        } else if (page !== "Log out") {
            setSelectedPage(page);
        }
        setAccountOpen(null);
        setNoticeOpen(false);
    };

    const logOut = async () => {
        if (isLoggingOut) return;

        closeOverlays();
        setLogoutError("");
        setIsLoggingOut(true);
        try {
            const { error } =
                await createSupabaseBrowserClient().auth.signOut();
            if (error) {
                setLogoutError("We couldn't log you out. Please try again.");
                return;
            }

            router.replace("/login");
            router.refresh();
        } catch (error) {
            if (error instanceof TypeError) {
                setLogoutError(
                    "The authentication service could not be reached. Check your connection and try again.",
                );
                return;
            }
            throw error;
        } finally {
            setIsLoggingOut(false);
        }
    };

    const sidebar = (placement: "desktop" | "mobile") => (
        <AppSidebar
            activePage={activePage}
            agentCount={isHydrationReady ? agents.length : null}
            identity={currentIdentity}
            onNavigate={navigateToPage}
            onClose={
                placement === "mobile"
                    ? () => setMobileNavigationOpen(false)
                    : undefined
            }
            accountOpen={accountOpen === "sidebar"}
            onAccountToggle={() => toggleAccount("sidebar")}
            onAccountClose={() => setAccountOpen(null)}
            onAccountSelect={selectAccountItem}
            isDark={isDark}
            onThemeToggle={() => setThemeMode(isDark ? "light" : "dark")}
            isLoggingOut={isLoggingOut}
            logoutError={logoutError}
            onLogout={logOut}
        />
    );

    return (
        <AppShellContext.Provider
            value={{
                activePage,
                userId: currentIdentity.userId,
                displayName: currentIdentity.displayName,
                email: currentIdentity.email,
                themeMode,
                setThemeMode,
                updateDisplayName: (userId, displayName) => {
                    if (currentIdentityRef.current.userId !== userId) return;
                    identityRequestVersionRef.current += 1;
                    const updatedIdentity = {
                        ...currentIdentityRef.current,
                        displayName,
                    };
                    currentIdentityRef.current = updatedIdentity;
                    setIdentityState((current) =>
                        current.currentIdentity.userId === userId
                            ? {
                                  ...current,
                                  currentIdentity: updatedIdentity,
                              }
                            : current,
                    );
                },
                navigate: navigateToPage,
            }}
        >
            <Suspense fallback={null}>
                <RoutePageSync
                    onNavigate={setSelectedPage}
                    onRouteChange={closeOverlays}
                />
            </Suspense>
            <div className="h-dvh overflow-hidden bg-background text-foreground">
                <div className="flex h-full min-h-0">
                    <div className="hidden h-full shrink-0 md:block">
                        {sidebar("desktop")}
                    </div>
                    <MobileNavigation
                        open={mobileNavigationOpen}
                        onClose={() => setMobileNavigationOpen(false)}
                    >
                        {sidebar("mobile")}
                    </MobileNavigation>
                    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
                        <AppHeader
                            activePage={activePage}
                            identity={currentIdentity}
                            notifications={notifications}
                            mobileNavigationOpen={mobileNavigationOpen}
                            onOpenMobileNavigation={() =>
                                setMobileNavigationOpen(true)
                            }
                            searchOpen={searchOpen}
                            onToggleSearch={() => {
                                setSearchOpen((open) => !open);
                                setNoticeOpen(false);
                                setAccountOpen(null);
                            }}
                            noticeOpen={noticeOpen}
                            onToggleNotice={toggleNotice}
                            accountOpen={accountOpen === "header"}
                            onToggleAccount={() => toggleAccount("header")}
                            onCloseAccount={() => setAccountOpen(null)}
                            onAccountSelect={selectAccountItem}
                            isDark={isDark}
                            onThemeToggle={() =>
                                setThemeMode(isDark ? "light" : "dark")
                            }
                            onCloseNotice={() => setNoticeOpen(false)}
                            isLoggingOut={isLoggingOut}
                            logoutError={logoutError}
                            onLogout={logOut}
                        />
                        {searchOpen && (
                            <WorkspaceSearch
                                onClose={() => setSearchOpen(false)}
                            />
                        )}
                        <main className="mx-auto min-h-0 w-full flex-1 overflow-y-auto overscroll-contain px-5 pb-16 pt-9 sm:px-8 sm:pt-11 lg:px-10">
                            {children}
                        </main>
                    </div>
                </div>
            </div>
        </AppShellContext.Provider>
    );
}
