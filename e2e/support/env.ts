/** Test credentials come from the environment only. Never log their values. */
export function requireCredentials() {
    const email = process.env.E2E_USER_EMAIL?.trim();
    const password = process.env.E2E_USER_PASSWORD;
    if (!email || !password) {
        throw new Error(
            "E2E_USER_EMAIL and E2E_USER_PASSWORD must be set to a dedicated test account. See the README's End-to-end tests section.",
        );
    }
    return { email, password };
}
