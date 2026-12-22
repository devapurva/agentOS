import { Suspense } from "react";
import { LoginForm } from "@/components/auth/login-form";
import { LoginPageContent } from "@/components/auth/login-page-content";

export default function LoginPage() {
    return (
        <Suspense fallback={<LoginForm confirmationError={false} />}>
            <LoginPageContent />
        </Suspense>
    );
}
