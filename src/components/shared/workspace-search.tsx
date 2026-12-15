"use client";

import { Search, X } from "lucide-react";

type WorkspaceSearchProps = {
    onClose: () => void;
};

export function WorkspaceSearch({ onClose }: WorkspaceSearchProps) {
    return (
        <div className="border-b border-border/70 px-4 py-3 sm:px-7 lg:px-10">
            <div className="mx-auto flex max-w-5xl items-center gap-2 rounded-lg border border-border bg-card px-3 py-2">
                <Search className="size-4 text-muted-foreground" />
                <input
                    autoFocus
                    placeholder="Search your workspace..."
                    className="w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
                    aria-label="Search your workspace"
                />
                <button onClick={onClose} aria-label="Close search">
                    <X className="size-4 text-muted-foreground" />
                </button>
            </div>
        </div>
    );
}
