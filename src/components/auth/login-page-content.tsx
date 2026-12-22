"use client";

import { useSearchParams } from "next/navigation";
import { LoginForm } from "@/components/auth/login-form";

export function LoginPageContent() {
    const searchParams = useSearchParams();

    return (
        <LoginForm
            confirmationError={
                searchParams.get("error") === "confirmation"
            }
        />
    );
}
