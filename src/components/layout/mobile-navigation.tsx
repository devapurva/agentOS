"use client";

import type { MouseEvent, ReactNode } from "react";

type MobileNavigationProps = {
    open: boolean;
    onClose: () => void;
    children: ReactNode;
};

export function MobileNavigation({
    open,
    onClose,
    children,
}: MobileNavigationProps) {
    if (!open) return null;

    const stopPropagation = (event: MouseEvent<HTMLDivElement>) =>
        event.stopPropagation();

    return (
        <div
            className="fixed inset-0 z-40 bg-black/60 md:hidden"
            onClick={onClose}
            role="dialog"
            aria-modal="true"
            aria-label="Mobile navigation"
        >
            <div className="h-full w-70" onClick={stopPropagation}>
                {children}
            </div>
        </div>
    );
}
