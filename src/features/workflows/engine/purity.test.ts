import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const source = path.resolve(import.meta.dirname, "../../..");
const ALLOWED_PACKAGES = ["zod"];

/** Every package the file needs, directly or through project modules. */
function findPackages(file: string, seen = new Set<string>()): Set<string> {
    const packages = new Set<string>();
    if (seen.has(file)) return packages;
    seen.add(file);

    const code = readFileSync(file, "utf8");
    // Matches imports and re-exports, including type-only ones.
    const specifiers = code.matchAll(
        /(?:\bfrom\s+|\bimport\s*\(?\s*)["']([^"']+)["']/g,
    );
    for (const [, specifier] of specifiers) {
        if (!specifier.startsWith("@/")) {
            packages.add(specifier);
            continue;
        }
        const target = path.join(source, `${specifier.slice(2)}.ts`);
        expect(existsSync(target), target).toBe(true);
        for (const name of findPackages(target, seen)) packages.add(name);
    }
    return packages;
}

describe("engine purity", () => {
    const files = readdirSync(import.meta.dirname).filter(
        (name) => name.endsWith(".ts") && !name.includes("test"),
    );

    it.each(files)("%s depends on nothing outside pure code", (name) => {
        const packages = findPackages(path.join(import.meta.dirname, name));

        expect(
            [...packages].filter((item) => !ALLOWED_PACKAGES.includes(item)),
        ).toEqual([]);
    });
});
