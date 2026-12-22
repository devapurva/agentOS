import { NextResponse, type NextRequest } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";

function getSafeRedirectPath(value: string | null, origin: string) {
    if (!value?.startsWith("/") || value.startsWith("//")) {
        return "/dashboard";
    }

    const destination = new URL(value, origin);
    if (destination.origin !== origin) return "/dashboard";

    return `${destination.pathname}${destination.search}${destination.hash}`;
}

export async function GET(request: NextRequest) {
    const code = request.nextUrl.searchParams.get("code");
    if (!code) {
        return NextResponse.redirect(
            new URL("/login?error=confirmation", request.url),
        );
    }

    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);

    if (error) {
        return NextResponse.redirect(
            new URL("/login?error=confirmation", request.url),
        );
    }

    const redirectPath = getSafeRedirectPath(
        request.nextUrl.searchParams.get("next"),
        request.nextUrl.origin,
    );
    return NextResponse.redirect(new URL(redirectPath, request.url));
}
