"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AuthField } from "@/components/auth/auth-field";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

type SignupErrors = {
    displayName?: string;
    email?: string;
    password?: string;
    confirmPassword?: string;
};

function validateEmail(email: string): string | undefined {
    if (!email.trim()) return "Enter your email address.";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
        return "Enter a valid email address.";
    }
}

export function SignupForm() {
    const router = useRouter();
    const [displayName, setDisplayName] = useState("");
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [confirmPassword, setConfirmPassword] = useState("");
    const [errors, setErrors] = useState<SignupErrors>({});
    const [formError, setFormError] = useState("");
    const [confirmationMessage, setConfirmationMessage] = useState("");
    const [isSubmitting, setIsSubmitting] = useState(false);

    const submit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (isSubmitting) return;

        const nextErrors: SignupErrors = {};
        if (!displayName.trim()) {
            nextErrors.displayName = "Enter your display name.";
        }
        const emailError = validateEmail(email);
        if (emailError) nextErrors.email = emailError;
        if (!password) {
            nextErrors.password = "Enter a password.";
        } else if (password.length < 8) {
            nextErrors.password = "Password must be at least 8 characters.";
        }
        if (!confirmPassword) {
            nextErrors.confirmPassword = "Confirm your password.";
        } else if (confirmPassword !== password) {
            nextErrors.confirmPassword = "Passwords do not match.";
        }

        setErrors(nextErrors);
        setFormError("");
        setConfirmationMessage("");
        if (Object.keys(nextErrors).length > 0) return;

        setIsSubmitting(true);
        try {
            const { data, error } =
                await createSupabaseBrowserClient().auth.signUp({
                    email: email.trim(),
                    password,
                    options: {
                        data: { display_name: displayName.trim() },
                        emailRedirectTo: `${window.location.origin}/auth/callback?next=/dashboard`,
                    },
                });

            if (error) {
                setFormError(
                    error.status === 429
                        ? "Too many signup attempts. Wait a little and try again."
                        : "We couldn't create your account. Check your details and try again.",
                );
                return;
            }

            if (data.session) {
                router.replace("/dashboard");
                router.refresh();
                return;
            }

            setConfirmationMessage(
                "Check your inbox for a confirmation link to finish creating your account. If you already have an account, you can sign in instead.",
            );
        } catch (error) {
            if (error instanceof TypeError) {
                setFormError(
                    "The authentication service could not be reached. Check your connection and try again.",
                );
                return;
            }
            throw error;
        } finally {
            setIsSubmitting(false);
        }
    };

    return (
        <section className="rounded-2xl border border-border/80 bg-card p-6 shadow-xl shadow-black/5 sm:p-8">
            <h1 className="text-2xl font-semibold tracking-[-0.04em]">
                Create your account
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                Set up your AgentOS workspace.
            </p>

            {confirmationMessage && (
                <p
                    role="status"
                    className="mt-5 rounded-lg border border-primary/30 bg-primary/10 px-3 py-2.5 text-sm text-foreground"
                >
                    {confirmationMessage}
                </p>
            )}

            <form
                method="post"
                onSubmit={submit}
                className="mt-6 space-y-4"
                noValidate
            >
                <AuthField
                    id="display-name"
                    label="Display name"
                    autoComplete="name"
                    value={displayName}
                    onChange={(value) => {
                        setDisplayName(value);
                        setErrors((current) => ({
                            ...current,
                            displayName: value.trim()
                                ? undefined
                                : current.displayName,
                        }));
                        setFormError("");
                        setConfirmationMessage("");
                    }}
                    error={errors.displayName}
                />
                <AuthField
                    id="email"
                    label="Email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(value) => {
                        setEmail(value);
                        setErrors((current) => ({
                            ...current,
                            email: current.email ? validateEmail(value) : undefined,
                        }));
                        setFormError("");
                        setConfirmationMessage("");
                    }}
                    error={errors.email}
                />
                <AuthField
                    id="password"
                    label="Password"
                    type="password"
                    autoComplete="new-password"
                    value={password}
                    onChange={(value) => {
                        setPassword(value);
                        setErrors((current) => ({
                            ...current,
                            password: current.password
                                ? !value
                                    ? "Enter a password."
                                    : value.length < 8
                                      ? "Password must be at least 8 characters."
                                      : undefined
                                : undefined,
                            confirmPassword:
                                current.confirmPassword &&
                                confirmPassword !== value
                                    ? "Passwords do not match."
                                    : undefined,
                        }));
                        setFormError("");
                        setConfirmationMessage("");
                    }}
                    error={errors.password}
                />
                <AuthField
                    id="confirm-password"
                    label="Confirm password"
                    type="password"
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(value) => {
                        setConfirmPassword(value);
                        setErrors((current) => ({
                            ...current,
                            confirmPassword: current.confirmPassword
                                ? !value
                                    ? "Confirm your password."
                                    : value !== password
                                      ? "Passwords do not match."
                                      : undefined
                                : undefined,
                        }));
                        setFormError("");
                        setConfirmationMessage("");
                    }}
                    error={errors.confirmPassword}
                />

                {formError && (
                    <p
                        role="alert"
                        className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
                    >
                        {formError}
                    </p>
                )}

                <button
                    type="submit"
                    disabled={isSubmitting}
                    className="flex h-10 w-full items-center justify-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60"
                >
                    {isSubmitting ? "Creating account..." : "Create account"}
                </button>
            </form>

            <p className="mt-6 text-center text-sm text-muted-foreground">
                Already have an account?{" "}
                <Link
                    href="/login"
                    className="font-medium text-primary hover:underline"
                >
                    Sign in
                </Link>
            </p>
        </section>
    );
}
