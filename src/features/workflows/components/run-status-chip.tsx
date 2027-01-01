import type { LucideIcon } from "lucide-react";

export function StatusChip({
    appearance: { label, Icon, chip, spin },
    label: labelOverride,
}: {
    appearance: { label: string; Icon: LucideIcon; chip: string; spin?: boolean };
    label?: string;
}) {
    return (
        <span
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${chip}`}
        >
            <Icon
                className={`size-3 ${spin ? "motion-safe:animate-spin" : ""}`}
                aria-hidden="true"
            />
            {labelOverride ?? label}
        </span>
    );
}
