import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { Installation } from "../core/installation";
import { Advisories } from "./advisories";
import type { Advisory } from "./advisories";
import { Signing } from "./signing";
import { Ui } from "./ui";
import { VERSION } from "./version";

export type Release = { version: string; deprecated?: string };

export type Latest = {
    tags: Record<string, string>;
    deprecated?: string;
};

export class Releases {
    static readonly REGISTRY = "https://registry.npmjs.org";
    static readonly PACKAGE = "@takodotid/circuit";
    static readonly DOWNLOADS = "https://github.com/takodotid/circuit/releases/download";
    static readonly NOTES = "https://github.com/takodotid/circuit/releases/tag";

    private static readonly FRESH_SECONDS = 30;
    private static readonly TIMEOUT_MS = 3000;
    private static readonly ALREADY_UPDATED = "CIRCUIT_UPDATED";

    static readonly OFFERED = 5;

    private static readonly VERSIONS_TIMEOUT_MS = 9000;

    private static readonly SHORT_PACKUMENT = "application/vnd.npm.install-v1+json";

    private static readonly SECOND_MS = 1000;

    private static readonly CORE_PARTS = 3;

    static readonly EXECUTABLE_MODE = 0o755;

    private static cachePath(): string {
        return join(Installation.home(), "latest.json");
    }

    static compare(a: string, b: string): number {
        const parse = (version: string) => {
            const [core, pre] = version.replace(/^v/, "").split("-", 2) as [string, string | undefined];
            return { core: core.split(".").map(Number), pre: pre?.split(".") ?? [] };
        };
        const left = parse(a);
        const right = parse(b);

        for (let i = 0; i < Releases.CORE_PARTS; i++) {
            const difference = (left.core[i] ?? 0) - (right.core[i] ?? 0);
            if (difference) return difference;
        }

        if (!left.pre.length || !right.pre.length) return right.pre.length - left.pre.length;

        for (let i = 0; i < Math.max(left.pre.length, right.pre.length); i++) {
            const x = left.pre[i];
            const y = right.pre[i];
            if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
            if (x === y) continue;

            const numbers = /^\d+$/.test(x) && /^\d+$/.test(y);
            return numbers ? Number(x) - Number(y) : x < y ? -1 : 1;
        }

        return 0;
    }

    private static major(version: string): number {
        return Number(version.replace(/^v/, "").split(".")[0]);
    }

    static target(latest: Latest, current = VERSION): string | undefined {
        const candidates = [latest.tags.latest, current.includes("-") ? latest.tags.rc : undefined].filter(
            (version): version is string => version !== undefined && Releases.major(version) === Releases.major(current)
        );

        return candidates.sort((a, b) => Releases.compare(b, a))[0];
    }

    static newerMajor(latest: Latest, current = VERSION): string | undefined {
        const stable = latest.tags.latest;
        return stable && Releases.major(stable) > Releases.major(current) ? stable : undefined;
    }

    private static readCache(): { checked: number; version: string; latest: Latest } | undefined {
        try {
            const cached = JSON.parse(readFileSync(Releases.cachePath(), "utf8"));
            return cached.version === VERSION ? cached : undefined;
        } catch {
            return undefined;
        }
    }

    private static async json(url: string): Promise<Record<string, unknown>> {
        const response = await fetch(url, { signal: AbortSignal.timeout(Releases.TIMEOUT_MS), headers: { accept: "application/json" } });
        if (!response.ok) throw new Error(`the registry sent the status ${response.status}`);
        return (await response.json()) as Record<string, unknown>;
    }

    static async latest(fresh = false): Promise<{ latest?: Latest; offline: boolean }> {
        const cached = Releases.readCache();
        if (!fresh && cached && Date.now() - cached.checked < Releases.FRESH_SECONDS * Releases.SECOND_MS)
            return { latest: cached.latest, offline: false };

        try {
            const notPublished: Record<string, unknown> = {};
            const [tags, own] = await Promise.all([
                Releases.json(`${Releases.REGISTRY}/-/package/${Releases.PACKAGE}/dist-tags`),
                Releases.json(`${Releases.REGISTRY}/${Releases.PACKAGE}/${VERSION}`).catch(() => notPublished),
            ]);
            const latest: Latest = {
                tags: tags as Record<string, string>,
                ...(typeof own.deprecated === "string" ? { deprecated: own.deprecated } : {}),
            };

            try {
                mkdirSync(Installation.home(), { recursive: true });
                writeFileSync(Releases.cachePath(), JSON.stringify({ checked: Date.now(), version: VERSION, latest }));
            } catch {}
            return { latest, offline: false };
        } catch {
            return { ...(cached ? { latest: cached.latest } : {}), offline: true };
        }
    }

    static advisories(fresh = false): Promise<{ advisories: Advisory[]; offline: boolean }> {
        return Advisories.read(Installation.home(), fresh);
    }

    static affecting(advisories: readonly Advisory[], version: string): Advisory[] {
        return Advisories.affecting(advisories, version, Releases.compare);
    }

    static async check(argv: readonly string[]): Promise<void> {
        const [{ latest, offline }, advisories] = await Ui.wait("Find a newer version of Circuit", () =>
            Promise.all([Releases.latest(), Releases.advisories()])
        );

        if (offline || advisories.offline)
            Ui.warn("Circuit cannot connect to the npm registry or to GitHub. Thus it did not check for updates or security advisories.");
        if (latest?.deprecated) Ui.warn(`Circuit ${VERSION} is deprecated: ${latest.deprecated}`);

        const major = latest && Releases.newerMajor(latest);
        if (major)
            Ui.warn(
                `Circuit ${major}, a new major version, is available. This Circuit stays on ${Releases.major(VERSION)}.x. Before you update, read the changes at https://circuit.tako.id.`
            );

        const target = latest && Releases.target(latest);
        if (!target || Releases.compare(VERSION, target) >= 0 || Releases.affecting(advisories.advisories, target).length) return;

        const binary = Installation.binary();
        const packaged = Installation.packaged();
        if (!binary || packaged || process.env[Releases.ALREADY_UPDATED]) {
            Ui.warn(`Circuit ${target} is available, and this is ${VERSION}.${packaged ? ` To update it, run: ${packaged.update}` : ""}`);
            return;
        }

        try {
            Releases.replace(binary, await Ui.step(`Update Circuit to ${target}`, () => Releases.fetchBinary(target)));
        } catch (error) {
            Ui.warn(`Circuit ${target} is available, but Circuit cannot install it: ${(error as Error).message}`);
            return;
        }
        Ui.done(`Circuit updated the app to ${target}. The version of each project does not change.`);

        const result = spawnSync(binary, argv, { stdio: "inherit", env: { ...process.env, [Releases.ALREADY_UPDATED]: "1" } });
        if (result.error) Ui.fail(`Circuit ${target} did not start: ${result.error.message}`);
        process.exit(result.status ?? 1);
    }

    static asset(platform: string = process.platform, arch: string = process.arch): string | undefined {
        const systems: Record<string, string> = { linux: "linux", darwin: "darwin", win32: "windows" };
        const system = systems[platform];
        if (!system || !["x64", "arm64"].includes(arch) || (system === "windows" && arch !== "x64")) return undefined;

        return `circuit-${system}-${arch}${system === "windows" ? ".exe" : ""}`;
    }

    static tidy(): void {
        const binary = Installation.binary();
        if (!binary) return;

        const folder = dirname(binary);
        for (const name of readdirSync(folder).filter((file) => file.startsWith(`${basename(binary)}.old`))) {
            try {
                rmSync(join(folder, name), { force: true });
            } catch {}
        }
    }

    static expectedHash(sums: Buffer, signature: string, asset: string, keys: readonly string[] = Signing.KEYS): string {
        if (!Signing.verify(sums, signature, keys))
            throw new Error(
                "The file SHA256SUMS of the release does not have the signature of Circuit. Circuit did not install the release."
            );

        const expected = sums
            .toString("utf8")
            .split("\n")
            .find((line) => line.trim().endsWith(` ${asset}`) || line.trim().endsWith(`*${asset}`))
            ?.split(/\s+/)[0];
        if (!expected) throw new Error(`The file SHA256SUMS of the release has no line for ${asset}.`);
        return expected;
    }

    static async fetchBinary(version: string): Promise<Buffer> {
        const asset = Releases.asset() ?? Ui.fail(`Circuit is not available for ${process.platform} ${process.arch}.`);
        const download = async (file: string) => {
            const response = await fetch(`${Releases.DOWNLOADS}/v${version}/${file}`);
            if (!response.ok) throw new Error(`${file} of Circuit ${version}: GitHub sent the status ${response.status}`);
            return Buffer.from(await response.arrayBuffer());
        };

        const [file, sums, signature] = await Promise.all([download(asset), download("SHA256SUMS"), download("SHA256SUMS.sig")]);
        const expected = Releases.expectedHash(sums, signature.toString("utf8"), asset);
        const actual = createHash("sha256").update(file).digest("hex");
        if (expected !== actual)
            throw new Error(`${asset} does not match the signed SHA256SUMS of the release. Circuit did not install it.`);

        return file;
    }

    static async all(): Promise<Release[]> {
        try {
            const packument = await Ui.step("Find a newer version of Circuit", async () => {
                const response = await fetch(`${Releases.REGISTRY}/${Releases.PACKAGE}`, {
                    signal: AbortSignal.timeout(Releases.VERSIONS_TIMEOUT_MS),
                    headers: { accept: Releases.SHORT_PACKUMENT },
                });
                if (!response.ok) throw new Error(`the registry sent the status ${response.status}`);
                return (await response.json()) as { versions?: Record<string, { deprecated?: string }> };
            });
            return Object.entries(packument.versions ?? {}).map(([version, about]) => ({
                version,
                ...(about.deprecated ? { deprecated: about.deprecated } : {}),
            }));
        } catch {
            return Ui.fail(
                "Circuit cannot connect to the npm registry to find the newest version. Check the internet connection, and then try again."
            );
        }
    }

    static choices(
        releases: readonly Release[],
        current: string,
        advisories: readonly Advisory[] = [],
        count = Releases.OFFERED
    ): Release[] {
        const safe = releases
            .filter(
                (release) =>
                    Releases.major(release.version) === Releases.major(current) &&
                    Releases.compare(release.version, current) > 0 &&
                    !Releases.affecting(advisories, release.version).length &&
                    (current.includes("-") || !release.version.includes("-"))
            )
            .sort((a, b) => Releases.compare(b.version, a.version));

        const offered = safe.slice(0, count);
        const smallestUpdate = safe.at(-1);
        if (smallestUpdate && !offered.includes(smallestUpdate)) offered[offered.length - 1] = smallestUpdate;
        return offered;
    }

    static async pick(current: string, confirmed: boolean, what: string): Promise<string | undefined> {
        const [releases, { advisories }] = await Promise.all([Releases.all(), Releases.advisories(true)]);
        const choices = Releases.choices(releases, current, advisories);
        const affected = Releases.affecting(advisories, current);
        const closest = choices.at(-1)?.version;

        if (!choices.length) {
            if (affected.length)
                Ui.fail(
                    `${what} uses Circuit ${current}, which has the security problem ${affected[0]!.id}. No version of ${Releases.major(current)}.x fixes this problem at this time. Refer to ${affected[0]!.url}.`
                );
            Ui.done(`${what} uses Circuit ${current}, the newest version of ${Releases.major(current)}.x.`);
            return undefined;
        }
        if (confirmed) return choices[0]!.version;
        if (!Ui.interactive) Ui.fail("Circuit did not update. Without a terminal, add `--confirm` to get the newest version.");

        const problem = affected.map((advisory) => `${advisory.summary} (${advisory.severity}): ${advisory.url}`).join("\n");
        Ui.note(
            `${what} uses Circuit ${current}.${affected.length ? `\nThis version has a security problem. An update is mandatory:\n${problem}` : ""}\nThe changes are at https://github.com/takodotid/circuit/releases.\nAfter the update, run \`circuit validate\` and \`circuit diff\` before you use \`circuit apply\`.`,
            affected.length ? "Mandatory update" : "Update"
        );
        const picked = await Ui.select<string>(affected.length ? "Select a version without the problem." : "Select a version.", [
            ...choices.map((release, i) => ({
                value: release.version,
                label: release.version,
                hint: [
                    i === 0 ? "newest" : "",
                    release.version === closest && choices.length > 1 ? "nearest to your version, with the smallest changes" : "",
                    release.version.includes("-") ? "release candidate" : "",
                    release.deprecated ? `deprecated: ${release.deprecated}` : "",
                ]
                    .filter(Boolean)
                    .join(", "),
            })),
            ...(affected.length ? [] : [{ value: "", label: `Stay on ${current}` }]),
        ]);
        return picked || undefined;
    }

    static async updateApp(confirmed: boolean): Promise<string | undefined> {
        const binary =
            Installation.binary() ??
            Ui.fail("This Circuit runs from its source code. Update the source code, for example with `git pull`.");
        const packaged = Installation.packaged();
        if (packaged) Ui.fail(`A package manager installed this Circuit. To update it, run: ${packaged.update}`);
        const target = await Releases.pick(VERSION, confirmed, "The app");
        if (!target) return undefined;

        Releases.replace(binary, await Ui.step(`Download Circuit ${target}`, () => Releases.fetchBinary(target)));
        Ui.done(`Circuit updated the app to ${target}.`);
        return target;
    }

    static replace(binary: string, bytes: Buffer): void {
        const next = `${binary}.new`;
        writeFileSync(next, bytes);

        if (process.platform === "win32") {
            try {
                rmSync(`${binary}.old`, { force: true });
            } catch {}
            if (existsSync(`${binary}.old`)) renameSync(`${binary}.old`, `${binary}.old-${Date.now()}`);
            renameSync(binary, `${binary}.old`);
            renameSync(next, binary);
            return;
        }

        chmodSync(next, Releases.EXECUTABLE_MODE);
        renameSync(next, binary);
    }
}
