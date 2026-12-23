import { createSupabaseBrowserClient } from "@/lib/supabase/client";

export async function saveDisplayName(
    displayName: string,
    expectedUserId: string,
) {
    const trimmedDisplayName = displayName.trim();
    if (!trimmedDisplayName) {
        throw new Error("Enter a display name before saving.");
    }

    const supabase = createSupabaseBrowserClient();
    const {
        data: { user },
        error: authError,
    } = await supabase.auth.getUser();

    if (authError) {
        throw new Error(`Could not verify your session: ${authError.message}`);
    }
    if (!user) {
        throw new Error("You must be signed in to update your profile.");
    }
    if (user.id !== expectedUserId) {
        throw new Error("Your session changed. Please reload the workspace.");
    }

    const { error } = await supabase.from("profiles").upsert(
        {
            id: expectedUserId,
            display_name: trimmedDisplayName,
        },
        { onConflict: "id" },
    );

    if (error) {
        throw new Error(`Could not save your display name: ${error.message}`);
    }

    return trimmedDisplayName;
}
