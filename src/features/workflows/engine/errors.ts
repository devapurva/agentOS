/**
 * Bounds what a failed node may record. The database refuses a node.failed
 * event that leaves too little room for the events that must follow it, and a
 * run whose failure cannot be stored can only end as interrupted, so a handler
 * can never be allowed to decide how long its error is.
 *
 * Pure: no imports from outside the engine's own contracts.
 */

export const ERROR_CODE_MAX_LENGTH = 64;
export const ERROR_MESSAGE_MAX_LENGTH = 500;

export const GENERIC_ERROR = {
    code: "NODE_FAILED",
    message: "The node could not be completed.",
} as const;

/** Stable codes are upper snake case, such as AGENT_NOT_FOUND. */
const ERROR_CODE = new RegExp(`^[A-Z][A-Z0-9_]{0,${ERROR_CODE_MAX_LENGTH - 1}}$`);

// Control characters, line and paragraph separators, and the invisible
// formatting characters that can reorder or hide text (bidirectional marks and
// overrides, zero-width characters, the byte order mark).
const UNSAFE_CHARACTERS =
    /[\p{Cc}\u2028\u2029\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/gu;

/**
 * Shapes that are almost certainly credentials. A handler's message is meant to
 * be shown, so this is a second line of defense and not the first.
 */
const SECRET_PATTERNS: RegExp[] = [
    // Google API keys.
    /AIza[0-9A-Za-z_-]{20,}/g,
    // Bearer and basic authorization values.
    /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
    // Key-like tokens with a vendor prefix: sk-..., ghp_..., xoxb-...
    /\b(?:sk|pk|ghp|gho|ghs|xox[abpr])[-_][A-Za-z0-9_-]{12,}/g,
    // JSON web tokens.
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g,
    // Assignments such as api_key=..., "token": "...", password: ...
    /\b(?:api[_-]?key|secret|token|password|passwd|authorization)\b["']?\s*[:=]\s*["']?[^\s"',;]{4,}/gi,
    // Credentials in a URL.
    /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/gi,
    // Long unbroken runs that look like encoded keys.
    /\b[A-Za-z0-9+/_-]{40,}={0,2}/g,
];

const REDACTED = "[redacted]";
const ELLIPSIS = "…";

/** Cuts to a length in UTF-16 units without splitting a surrogate pair. */
function truncate(text: string, limit: number) {
    if (text.length <= limit) return text;
    let end = 0;
    for (const character of text) {
        if (end + character.length > limit) break;
        end += character.length;
    }
    return text.slice(0, end);
}

/**
 * Makes text safe to store and show: well-formed, free of control and
 * invisible formatting characters, free of anything that looks like a
 * credential, on one line, and no longer than the limit (in UTF-16 units, the
 * unit the engine counts in). Returns "" when nothing is left.
 */
export function sanitizeErrorText(
    value: unknown,
    limit = ERROR_MESSAGE_MAX_LENGTH,
): string {
    if (typeof value !== "string") return "";
    // Redaction runs on a bounded prefix: a megabyte message costs nothing,
    // and nothing past the limit would be kept anyway. The prefix is longer
    // than the limit so that a secret straddling the limit is still matched.
    let text = truncate(value, limit * 4)
        // Lone surrogates cannot be stored. Each becomes U+FFFD.
        .toWellFormed()
        .replace(UNSAFE_CHARACTERS, " ");
    for (const pattern of SECRET_PATTERNS) text = text.replace(pattern, REDACTED);
    text = text.replace(/\s+/g, " ").trim();
    if (text.length <= limit) return text;
    return truncate(text, limit - ELLIPSIS.length).trimEnd() + ELLIPSIS;
}

/**
 * The error a node failure is recorded with. Only a NodeExecutionError-shaped
 * value is trusted for its code: anything else, including provider exceptions,
 * is recorded generically so that their text is never persisted.
 */
export function boundNodeError(
    candidate: { code: unknown; message: unknown } | null,
): { code: string; message: string } {
    if (!candidate) return { ...GENERIC_ERROR };
    const { code } = candidate;
    if (typeof code !== "string" || !ERROR_CODE.test(code)) {
        return { ...GENERIC_ERROR };
    }
    const message = sanitizeErrorText(candidate.message);
    return { code, message: message || GENERIC_ERROR.message };
}
