import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { Installation } from "../core/installation";
import { Advisories } from "./advisories";
import type { Advisory } from "./advisories";
import { Signing } from "./signing";
import { Ui } from "./ui";
import { VERSION } from "./version";

export type Release = { version: string; published?: number; deprecated?: string };

/** The version that the user wants: a version, the latest version, or a version from the list. */
export type UpdateRequest = { version?: string | undefined; latest?: boolean | undefined; confirmed: boolean };

export type Registry = { tags: Record<string, string>; releases: Release[] };

type Packument = {
    "dist-tags"?: Record<string, string>;
    versions?: Record<string, { deprecated?: string }>;
    time?: Record<string, string>;
};

export class Releases {
    static readonly REGISTRY = "https://registry.npmjs.org";
    static readonly PACKAGE = "@takodotid/circuit";
    static readonly DOWNLOADS = "https://github.com/takodotid/circuit/releases/download";
    static readonly NOTES = "https://github.com/takodotid/circuit/releases/tag";

    private static readonly FRESH_MS = 3_600_000;
    private static readonly TIMEOUT_MS = 3000;
    private static readonly PATIENT_TIMEOUT_MS = 9000;

    static readonly WAIT_HOURS = 24;
    private static readonly HOUR_MS = 3_600_000;

    static readonly OFFERED = 5;

    private static readonly CORE_PARTS = 3;

    static readonly EXECUTABLE_MODE = 0o755;

    private static cachePath(): string {
        return join(Installation.home(), "releases.json");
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

    /** If a new release has a problem, the maintainers can correct it before Circuit offers it. */
    static waited(release: Release, now = Date.now()): boolean {
        return release.published !== undefined && now - release.published >= Releases.WAIT_HOURS * Releases.HOUR_MS;
    }

    /** The tag `latest` can go back to an older version, and Circuit then does not offer the version above it. */
    private static usable(registry: Registry, current: string, advisories: readonly Advisory[]): Release[] {
        const candidate = current.includes("-");
        const tags = [registry.tags.latest, candidate ? registry.tags.rc : undefined].filter((tag) => tag !== undefined);
        const newest = tags.toSorted(Releases.compare).at(-1);

        return registry.releases
            .filter(
                ({ version }) =>
                    Releases.major(version) === Releases.major(current) &&
                    Releases.compare(version, current) !== 0 &&
                    (newest === undefined || Releases.compare(version, newest) <= 0) &&
                    (candidate || !version.includes("-")) &&
                    !Releases.affecting(advisories, version).length
            )
            .toSorted((a, b) => Releases.compare(b.version, a.version));
    }

    static target(registry: Registry, current = VERSION, advisories: readonly Advisory[] = []): string | undefined {
        return Releases.usable(registry, current, advisories).find(
            (release) => Releases.compare(release.version, current) > 0 && !release.deprecated && Releases.waited(release)
        )?.version;
    }

    /** A release of the last 24 hours is an option only if all other newer versions have the problem. */
    private static newerFixes(usable: readonly Release[], current: string): Release[] {
        const newer = usable.filter((release) => Releases.compare(release.version, current) > 0);
        const waited = newer.filter((release) => Releases.waited(release));
        return waited.length ? waited : newer;
    }

    /** The nearest newer version is first, because it has the smallest changes. */
    static fixes(registry: Registry, current: string, advisories: readonly Advisory[]): Release[] {
        const usable = Releases.usable(registry, current, advisories);
        const older = usable.filter((release) => Releases.compare(release.version, current) < 0);
        return [...Releases.newerFixes(usable, current).toReversed(), ...older];
    }

    static newerMajor(registry: Registry, current = VERSION): string | undefined {
        const stable = registry.tags.latest;
        return stable && Releases.major(stable) > Releases.major(current) ? stable : undefined;
    }

    private static readCache(): { checked: number; registry: Registry } | undefined {
        try {
            return JSON.parse(readFileSync(Releases.cachePath(), "utf8"));
        } catch {
            return undefined;
        }
    }

    private static async download(timeout: number): Promise<Registry> {
        const response = await fetch(`${Releases.REGISTRY}/${Releases.PACKAGE}`, {
            signal: AbortSignal.timeout(timeout),
            headers: { accept: "application/json" },
        });
        if (!response.ok) throw new Error(`the registry sent the status ${response.status}`);

        const { "dist-tags": tags = {}, versions = {}, time = {} } = (await response.json()) as Packument;
        const releases = Object.entries(versions).map(([version, { deprecated }]): Release => {
            const published = Date.parse(time[version] ?? "");
            return { version, ...(Number.isNaN(published) ? {} : { published }), ...(deprecated ? { deprecated } : {}) };
        });
        return { tags, releases };
    }

    static async registry(fresh = false): Promise<{ registry?: Registry; offline: boolean }> {
        const cached = Releases.readCache();
        if (!fresh && cached && Date.now() - cached.checked < Releases.FRESH_MS) return { registry: cached.registry, offline: false };

        try {
            const registry = await Releases.download(fresh ? Releases.PATIENT_TIMEOUT_MS : Releases.TIMEOUT_MS);
            try {
                mkdirSync(Installation.home(), { recursive: true });
                writeFileSync(Releases.cachePath(), JSON.stringify({ checked: Date.now(), registry }));
            } catch {}
            return { registry, offline: false };
        } catch {
            return { ...(cached ? { registry: cached.registry } : {}), offline: true };
        }
    }

    static advisories(fresh = false): Promise<{ advisories: Advisory[]; offline: boolean }> {
        return Advisories.read(Installation.home(), fresh);
    }

    static affecting(advisories: readonly Advisory[], version: string): Advisory[] {
        return Advisories.affecting(advisories, version, Releases.compare);
    }

    static summary(advisories: readonly Advisory[]): string {
        return advisories.map((advisory) => `${advisory.summary} (${advisory.url})`).join(", ");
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

    private static async all(): Promise<Registry> {
        const { registry, offline } = await Ui.step("Find a newer version of Circuit", () => Releases.registry(true));
        if (registry && !offline) return registry;
        return Ui.fail(
            "Circuit cannot connect to the npm registry to find the latest version. Check the internet connection, and then try again."
        );
    }

    /** If the version has a security problem, an older version is also an option. */
    static choices(registry: Registry, current: string, advisories: readonly Advisory[] = [], count = Releases.OFFERED): Release[] {
        const affected = Releases.affecting(advisories, current).length > 0;
        const usable = Releases.usable(registry, current, advisories);
        const newer = Releases.newerFixes(usable, current).filter((release) => affected || Releases.waited(release));

        const offered = newer.slice(0, count);
        const smallestUpdate = newer.at(-1);
        if (smallestUpdate && !offered.includes(smallestUpdate)) offered[offered.length - 1] = smallestUpdate;

        const previous = usable.find((release) => Releases.compare(release.version, current) < 0);
        return affected && previous ? [...offered, previous] : offered;
    }

    private static tooNew(
        registry: Registry,
        current: string,
        advisories: readonly Advisory[],
        choices: readonly Release[]
    ): string | undefined {
        const release = Releases.usable(registry, current, advisories).find(
            (each) => Releases.compare(each.version, current) > 0 && !Releases.waited(each) && !choices.includes(each)
        );
        return (
            release &&
            `Circuit ${release.version} is the latest version, but it is less than ${Releases.WAIT_HOURS} hours old. Circuit does not recommend it before that time. To use it immediately, add \`--latest\`.`
        );
    }

    static async select({ version, latest, confirmed }: UpdateRequest, current: string, what: string): Promise<string | undefined> {
        if (version && latest) Ui.fail("Write a version or `--latest`, and not the two together.");
        if (version) return Releases.exact(version, current, what);
        return latest ? Releases.latest(current, what) : Releases.pick(current, confirmed, what);
    }

    private static async latest(current: string, what: string): Promise<string | undefined> {
        const [registry, { advisories }] = await Promise.all([Releases.all(), Releases.advisories(true)]);
        const newest = Releases.usable(registry, current, advisories).find((release) => !release.deprecated);
        if (!newest || Releases.compare(newest.version, current) < 0) {
            Releases.stay(registry, current, advisories, what);
            return undefined;
        }

        if (!Releases.waited(newest))
            Ui.warn(
                `Circuit ${newest.version} is less than ${Releases.WAIT_HOURS} hours old. If it has a problem, the maintainers can have no correction at this time.`
            );
        return newest.version;
    }

    private static stay(registry: Registry, current: string, advisories: readonly Advisory[], what: string): void {
        const [problem] = Releases.affecting(advisories, current);
        const major = Releases.major(current);
        if (problem)
            Ui.fail(
                `${what} uses Circuit ${current}, which has the security problem ${problem.id}. No version of ${major}.x fixes this problem at this time. Refer to ${problem.url}.`
            );

        const tooNew = Releases.tooNew(registry, current, advisories, []);
        Ui.done(`${what} uses Circuit ${current}${tooNew ? `. ${tooNew}` : `, the latest version of ${major}.x.`}`);
    }

    /** Gives the version that the user wrote, which can also be an older version. */
    private static async exact(written: string, current: string, what: string): Promise<string | undefined> {
        const version = written.replace(/^v/, "");
        const [{ releases }, { advisories }] = await Promise.all([Releases.all(), Releases.advisories(true)]);

        if (!releases.some((release) => release.version === version))
            Ui.fail(`There is no Circuit ${version}. All versions are at https://github.com/takodotid/circuit/releases.`);
        if (Releases.major(version) !== Releases.major(current))
            Ui.fail(`${what} uses Circuit ${current}. \`circuit update\` changes it only to a version of ${Releases.major(current)}.x.`);

        const [problem] = Releases.affecting(advisories, version);
        if (problem) Ui.fail(`Circuit ${version} has the security problem ${problem.id}. Refer to ${problem.url}.`);

        if (version !== current) return version;
        Ui.done(`${what} uses Circuit ${current}.`);
        return undefined;
    }

    private static async pick(current: string, confirmed: boolean, what: string): Promise<string | undefined> {
        const [registry, { advisories }] = await Promise.all([Releases.all(), Releases.advisories(true)]);
        const choices = Releases.choices(registry, current, advisories);
        const affected = Releases.affecting(advisories, current);
        const newer = choices.filter((release) => Releases.compare(release.version, current) > 0);
        const closest = newer.at(-1)?.version;
        const tooNew = Releases.tooNew(registry, current, advisories, choices);

        if (!choices.length) {
            Releases.stay(registry, current, advisories, what);
            return undefined;
        }
        if (confirmed) return choices[0]!.version;
        if (!Ui.interactive)
            Ui.fail(
                "Circuit did not update. Without a terminal, add `--confirm` to get the recommended version, or `--latest` to get the latest version."
            );

        const problem = affected.map((advisory) => `${advisory.summary} (${advisory.severity}): ${advisory.url}`).join("\n");
        Ui.note(
            `${what} uses Circuit ${current}.${affected.length ? `\nThis version has a security problem. An update is mandatory:\n${problem}` : ""}${tooNew ? `\n${tooNew}` : ""}\nThe changes are at https://github.com/takodotid/circuit/releases.\nAfter the update, run \`circuit validate\` and \`circuit diff\` before you use \`circuit apply\`.`,
            affected.length ? "Mandatory update" : "Update"
        );
        const picked = await Ui.select<string>(affected.length ? "Select a version without the problem." : "Select a version.", [
            ...choices.map((release) => ({
                value: release.version,
                label: release.version,
                hint: [
                    release === newer[0] ? (Releases.waited(release) ? "recommended" : "latest") : "",
                    release.version === closest && newer.length > 1 ? "nearest to your version, with the smallest changes" : "",
                    newer.includes(release) ? "" : "older than your version",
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
