"use client";

import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";

type AuthFieldProps = {
    id: string;
    label: string;
    type?: "email" | "password" | "text";
    value: string;
    onChange: (value: string) => void;
    autoComplete: string;
    error?: string;
};

export function AuthField({
    id,
    label,
    type = "text",
    value,
    onChange,
    autoComplete,
    error,
}: AuthFieldProps) {
    const errorId = `${id}-error`;
    const [passwordVisible, setPasswordVisible] = useState(false);
    const isPassword = type === "password";

    return (
        <div className="space-y-1.5">
            <label
                htmlFor={id}
                className="block text-[13px] font-medium text-foreground"
            >
                {label}
            </label>
            <div className="relative">
                <input
                    id={id}
                    name={id}
                    type={
                        isPassword && passwordVisible
                            ? "text"
                            : type
                    }
                    value={value}
                    onChange={(event) => onChange(event.target.value)}
                    autoComplete={autoComplete}
                    required
                    aria-invalid={Boolean(error)}
                    aria-describedby={error ? errorId : undefined}
                    className={`h-10 w-full rounded-lg bg-background px-3 text-sm text-foreground outline-none transition placeholder:text-muted-foreground focus:ring-2 ${isPassword ? "pr-10" : ""} ${error ? "border-2 border-destructive focus:border-destructive focus:ring-destructive/20" : "border border-input focus:border-ring focus:ring-ring/20"}`}
                />
                {isPassword && (
                    <button
                        type="button"
                        onClick={() =>
                            setPasswordVisible((visible) => !visible)
                        }
                        aria-label={
                            passwordVisible ? "Hide password" : "Show password"
                        }
                        aria-pressed={passwordVisible}
                        className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-r-lg text-muted-foreground transition hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                    >
                        {passwordVisible ? (
                            <EyeOff className="size-4" aria-hidden="true" />
                        ) : (
                            <Eye className="size-4" aria-hidden="true" />
                        )}
                    </button>
                )}
            </div>
            {error && (
                <p id={errorId} className="text-xs text-destructive">
                    {error}
                </p>
            )}
        </div>
    );
}
