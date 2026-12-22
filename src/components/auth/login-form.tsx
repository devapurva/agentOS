"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AuthField } from "@/components/auth/auth-field";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

type LoginFormProps = {
    confirmationError: boolean;
};

export function LoginForm({ confirmationError }: LoginFormProps) {
    const router = useRouter();
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [errors, setErrors] = useState<{ email?: string; password?: string }>(
        {},
    );
    const [formError, setFormError] = useState("");
    const [isSubmitting, setIsSubmitting] = useState(false);

    const clearCredentials = () => {
        setEmail("");
        setPassword("");
        setErrors({});
        setFormError("");
    };

    const submit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (isSubmitting) return;

        const nextErrors = {
            ...(!email.trim() ? { email: "Enter your email address." } : {}),
            ...(!password ? { password: "Enter your password." } : {}),
        };
        setErrors(nextErrors);
        setFormError("");
        if (Object.keys(nextErrors).length > 0) return;

        setIsSubmitting(true);
        try {
            const { error } =
                await createSupabaseBrowserClient().auth.signInWithPassword({
                    email: email.trim(),
                    password,
                });

            if (error) {
                setFormError(
                    "We couldn't sign you in with those details. Check your email and password and try again.",
                );
                return;
            }

            clearCredentials();
            router.replace("/dashboard");
            router.refresh();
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
                Welcome back
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                Sign in to continue to your AgentOS workspace.
            </p>

            {confirmationError && (
                <p
                    role="alert"
                    className="mt-5 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
                >
                    This confirmation link is invalid or has expired. Check
                    that you used the latest email, then sign in or create a
                    new account to receive another confirmation email.
                </p>
            )}

            <form
                method="post"
                onSubmit={submit}
                className="mt-6 space-y-4"
                noValidate
            >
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
                            ...(current.email && !value.trim()
                                ? { email: "Enter your email address." }
                                : { email: undefined }),
                        }));
                        setFormError("");
                    }}
                    error={errors.email}
                />
                <AuthField
                    id="password"
                    label="Password"
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(value) => {
                        setPassword(value);
                        setErrors((current) => ({
                            ...current,
                            ...(current.password && !value
                                ? { password: "Enter your password." }
                                : { password: undefined }),
                        }));
                        setFormError("");
                    }}
                    error={errors.password}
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
                    {isSubmitting ? "Signing in..." : "Sign in"}
                </button>
            </form>

            <p className="mt-6 text-center text-sm text-muted-foreground">
                Don&apos;t have an account?{" "}
                <Link
                    href="/signup"
                    onClick={clearCredentials}
                    className="font-medium text-primary hover:underline"
                >
                    Sign up
                </Link>
            </p>
        </section>
    );
}
