import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Advisory = {
    id: string;
    summary: string;
    severity: string;
    url: string;
    affected: string[];
    patched: string[];
};

type Compare = (a: string, b: string) => number;

export class Advisories {
    static readonly API = "https://api.github.com/repos/takodotid/circuit/security-advisories?state=published&per_page=100";
    static readonly PACKAGE = "@takodotid/circuit";

    private static readonly FRESH_SECONDS = 120;
    private static readonly TIMEOUT_MS = 3000;
    private static readonly SECOND_MS = 1000;

    static inRange(range: string, version: string, compare: Compare): boolean {
        return range
            .split(",")
            .map((part) => part.trim())
            .filter(Boolean)
            .every((part) => {
                const [, op = "=", bound = ""] = /^(<=|>=|<|>|=)?\s*v?(\S+)$/.exec(part) ?? [];
                const order = compare(version, bound);
                if (op === "<") return order < 0;
                if (op === "<=") return order <= 0;
                if (op === ">") return order > 0;
                if (op === ">=") return order >= 0;
                return order === 0;
            });
    }

    static affecting(advisories: readonly Advisory[], version: string, compare: Compare): Advisory[] {
        return advisories.filter((advisory) => advisory.affected.some((range) => Advisories.inRange(range, version, compare)));
    }

    static parse(answer: unknown): Advisory[] {
        if (!Array.isArray(answer)) return [];

        return answer.flatMap((item): Advisory[] => {
            const vulnerabilities = (Array.isArray(item?.vulnerabilities) ? item.vulnerabilities : []).filter(
                (vulnerability: any) => vulnerability?.package?.name === Advisories.PACKAGE
            );
            if (!vulnerabilities.length || typeof item.ghsa_id !== "string") return [];

            return [
                {
                    id: item.ghsa_id,
                    summary: String(item.summary ?? ""),
                    severity: String(item.severity ?? "unknown"),
                    url: String(item.html_url ?? `https://github.com/advisories/${item.ghsa_id}`),
                    affected: vulnerabilities
                        .map((vulnerability: any) => String(vulnerability.vulnerable_version_range ?? ""))
                        .filter(Boolean),
                    patched: vulnerabilities
                        .flatMap((vulnerability: any) => String(vulnerability.patched_versions ?? "").split(","))
                        .map((version: string) => version.trim())
                        .filter(Boolean),
                },
            ];
        });
    }

    static async read(home: string, fresh = false): Promise<{ advisories: Advisory[]; offline: boolean }> {
        const path = join(home, "advisories.json");
        let cached: { checked: number; advisories: Advisory[] } | undefined;
        try {
            cached = JSON.parse(readFileSync(path, "utf8"));
        } catch {}

        if (!fresh && cached && Date.now() - cached.checked < Advisories.FRESH_SECONDS * Advisories.SECOND_MS)
            return { advisories: cached.advisories, offline: false };

        try {
            const response = await fetch(Advisories.API, {
                signal: AbortSignal.timeout(Advisories.TIMEOUT_MS),
                headers: { accept: "application/vnd.github+json", "user-agent": "circuit" },
            });
            if (!response.ok) throw new Error(`GitHub sent the status ${response.status}`);

            const advisories = Advisories.parse(await response.json());
            try {
                mkdirSync(home, { recursive: true });
                writeFileSync(path, JSON.stringify({ checked: Date.now(), advisories }));
            } catch {}
            return { advisories, offline: false };
        } catch {
            return { advisories: cached?.advisories ?? [], offline: true };
        }
    }
}
