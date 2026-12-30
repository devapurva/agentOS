export type AIProviderErrorKind =
    /** The caller aborted the request. Not a failure of the provider. */
    | "cancelled"
    | "configuration"
    | "empty_response"
    | "rate_limit"
    | "timeout"
    | "unavailable";

export class AIProviderError extends Error {
    constructor(readonly kind: AIProviderErrorKind) {
        super(kind);
        this.name = "AIProviderError";
    }
}
