"use client";

import {
    useLayoutEffect,
    useRef,
    useState,
    type FormEvent,
} from "react";
import { useAppShell } from "@/components/layout/app-shell-context";
import { saveDisplayName } from "@/features/settings/settings-repository";

export function SettingsPage() {
    const {
        userId,
        displayName,
        email,
        themeMode,
        setThemeMode,
        updateDisplayName,
    } = useAppShell();
    const [formState, setFormState] = useState(() => ({
        userId,
        baselineDisplayName: displayName,
        displayName,
    }));
    const [savingUserIds, setSavingUserIds] = useState<Set<string>>(
        () => new Set(),
    );
    const [messages, setMessages] = useState({
        userId,
        error: "",
        success: "",
    });
    const currentUserIdRef = useRef(userId);
    const inFlightUserIdsRef = useRef(new Set<string>());
    useLayoutEffect(() => {
        currentUserIdRef.current = userId;
    }, [userId]);

    const formMatchesUser = formState.userId === userId;
    const formIsDirty =
        formMatchesUser &&
        formState.displayName !== formState.baselineDisplayName;
    const editedDisplayName = formIsDirty
        ? formState.displayName
        : displayName;
    const isSaving = userId !== null && savingUserIds.has(userId);
    const errorMessage = messages.userId === userId ? messages.error : "";
    const successMessage = messages.userId === userId ? messages.success : "";

    const submit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const submittedUserId = userId;
        if (
            !submittedUserId ||
            inFlightUserIdsRef.current.has(submittedUserId)
        ) {
            if (!submittedUserId) {
                setMessages({
                    userId,
                    error: "You must be signed in to update your profile.",
                    success: "",
                });
            }
            return;
        }

        const trimmedDisplayName = editedDisplayName.trim();
        if (!trimmedDisplayName) {
            setMessages({
                userId: submittedUserId,
                error: "Enter a display name before saving.",
                success: "",
            });
            return;
        }

        inFlightUserIdsRef.current.add(submittedUserId);
        setSavingUserIds((current) => new Set(current).add(submittedUserId));
        setMessages({ userId: submittedUserId, error: "", success: "" });
        try {
            const savedDisplayName = await saveDisplayName(
                trimmedDisplayName,
                submittedUserId,
            );
            if (currentUserIdRef.current !== submittedUserId) return;

            setFormState({
                userId: submittedUserId,
                baselineDisplayName: savedDisplayName,
                displayName: savedDisplayName,
            });
            updateDisplayName(submittedUserId, savedDisplayName);
            setMessages({
                userId: submittedUserId,
                error: "",
                success: "Your display name has been saved.",
            });
        } catch (error) {
            if (currentUserIdRef.current === submittedUserId) {
                setMessages({
                    userId: submittedUserId,
                    error:
                        error instanceof TypeError
                            ? "The profile service could not be reached. Check your connection and try again."
                            : error instanceof Error
                              ? error.message
                              : "We couldn't save your display name. Please try again.",
                    success: "",
                });
            }
        } finally {
            inFlightUserIdsRef.current.delete(submittedUserId);
            setSavingUserIds((current) => {
                if (!current.has(submittedUserId)) return current;
                const next = new Set(current);
                next.delete(submittedUserId);
                return next;
            });
        }
    };

    return (
        <div className="flex min-w-0 flex-col gap-7 sm:gap-8">
            <section>
                <p className="mb-1.5 text-xs font-medium text-primary sm:mb-2">
                    Workspace / Settings
                </p>
                <h1 className="text-balance text-[26px] font-semibold tracking-[-0.045em] sm:text-[32px]">
                    Settings
                </h1>
                <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-muted-foreground sm:text-sm">
                    Manage your profile and customize your appearance.
                </p>
            </section>

            <section
                aria-labelledby="profile-heading"
                className="rounded-xl border border-border/80 bg-card p-5 sm:p-6"
            >
                <div className="mb-5">
                    <h2
                        id="profile-heading"
                        className="text-sm font-semibold tracking-[-0.02em]"
                    >
                        Profile
                    </h2>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                        Your display name is shown across your AgentOS
                        workspace.
                    </p>
                </div>

                <form
                    onSubmit={submit}
                    className="max-w-xl space-y-4"
                    noValidate
                >
                    <div>
                        <label
                            htmlFor="settings-display-name"
                            className="mb-2 block text-xs font-medium"
                        >
                            Display name
                        </label>
                        <input
                            id="settings-display-name"
                            name="displayName"
                            autoComplete="name"
                            required
                            value={editedDisplayName}
                            disabled={isSaving}
                            onChange={(event) => {
                                setFormState({
                                    userId,
                                    baselineDisplayName: displayName,
                                    displayName: event.target.value,
                                });
                                setMessages({
                                    userId,
                                    error: "",
                                    success: "",
                                });
                            }}
                            aria-invalid={Boolean(errorMessage)}
                            className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground outline-none transition focus:border-ring focus:ring-2 focus:ring-ring/20"
                        />
                    </div>

                    <div>
                        <label
                            htmlFor="settings-email"
                            className="mb-2 block text-xs font-medium"
                        >
                            Email address
                        </label>
                        <input
                            id="settings-email"
                            type="email"
                            value={email ?? ""}
                            readOnly
                            aria-readonly="true"
                            className="h-10 w-full rounded-lg border border-input bg-muted/50 px-3 text-sm text-muted-foreground outline-none"
                        />
                    </div>

                    {errorMessage && (
                        <p
                            role="alert"
                            className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
                        >
                            {errorMessage}
                        </p>
                    )}
                    {successMessage && (
                        <p
                            role="status"
                            className="rounded-lg border border-primary/30 bg-primary/10 px-3 py-2.5 text-sm text-foreground"
                        >
                            {successMessage}
                        </p>
                    )}

                    <button
                        type="submit"
                        disabled={
                            isSaving ||
                            !userId ||
                            editedDisplayName.trim() === displayName
                        }
                        className="inline-flex h-10 items-center justify-center rounded-lg bg-primary px-4 text-xs font-medium text-primary-foreground transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                        {isSaving ? "Saving..." : "Save changes"}
                    </button>
                </form>
            </section>

            <section
                aria-labelledby="appearance-heading"
                className="rounded-xl border border-border/80 bg-card p-5 sm:p-6"
            >
                <div>
                    <h2
                        id="appearance-heading"
                        className="text-sm font-semibold tracking-[-0.02em]"
                    >
                        Appearance
                    </h2>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                        Choose whether AgentOS follows your device setting or
                        always uses a specific theme.
                    </p>
                </div>
                <fieldset
                    aria-describedby="appearance-description"
                    className="mt-4 max-w-xl"
                >
                    <legend className="sr-only">Theme preference</legend>
                    <p
                        id="appearance-description"
                        className="sr-only"
                    >
                        System follows your operating system&apos;s light or dark
                        preference.
                    </p>
                    <div className="grid gap-2 sm:grid-cols-3">
                        {(
                            [
                                ["system", "System"],
                                ["light", "Light"],
                                ["dark", "Dark"],
                            ] as const
                        ).map(([mode, label]) => {
                            const selected = themeMode === mode;

                            return (
                                <label
                                    key={mode}
                                    className={`flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-3 text-xs font-medium transition focus-within:ring-2 focus-within:ring-ring/40 ${
                                        selected
                                            ? "border-primary bg-primary/5 text-foreground"
                                            : "border-border/80 bg-background text-muted-foreground hover:bg-accent"
                                    }`}
                                >
                                    <input
                                        type="radio"
                                        name="theme-preference"
                                        value={mode}
                                        checked={selected}
                                        onChange={() => setThemeMode(mode)}
                                        className="size-4 accent-primary"
                                    />
                                    <span>{label}</span>
                                    {selected && (
                                        <span className="ml-auto text-[10px] text-primary">
                                            Selected
                                        </span>
                                    )}
                                </label>
                            );
                        })}
                    </div>
                </fieldset>
            </section>
        </div>
    );
}
