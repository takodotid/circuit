import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Advisories } from "../../src/cli/advisories";
import type { Advisory } from "../../src/cli/advisories";
import { Releases } from "../../src/cli/releases";
import type { Registry, Release } from "../../src/cli/releases";
import { Signing } from "../../src/cli/signing";
import { VERSION } from "../../src/cli/version";

test("Circuit obeys Semantic Versioning, with a release candidate before its release", () => {
    const ordered = ["0.43.1", "1.0.0-rc.0", "1.0.0-rc.2", "1.0.0-rc.10", "1.0.0", "1.0.1", "1.1.0", "2.0.0"];

    for (let i = 0; i < ordered.length - 1; i++) {
        expect(Releases.compare(ordered[i]!, ordered[i + 1]!)).toBeLessThan(0);
        expect(Releases.compare(ordered[i + 1]!, ordered[i]!)).toBeGreaterThan(0);
    }

    expect(Releases.compare("1.0.0-rc.1", "1.0.0-rc.1")).toBe(0);
    expect(Releases.compare("v1.2.3", "1.2.3")).toBe(0);
});

const HOUR_MS = 3_600_000;
const NOW = Date.parse("2027-01-10T00:00:00Z");
const DAY_OLD = NOW - 24 * HOUR_MS;

const registryOf = (tags: Record<string, string>, versions: readonly (string | Release)[]): Registry => ({
    tags,
    releases: versions.map((each) => (typeof each === "string" ? { version: each, published: DAY_OLD } : each)),
});

beforeAll(() => setSystemTime(NOW));
afterAll(() => setSystemTime());

test("an update stays on the same `x` of `x.y.z`, and a release candidate can get the newest candidate", () => {
    const registry = registryOf({ latest: "1.0.0", rc: "1.1.0-rc.1" }, ["0.43.1", "1.0.0-rc.1", "1.0.0", "1.1.0-rc.1"]);
    expect(Releases.target(registry, "1.0.0")).toBeUndefined();
    expect(Releases.target(registry, "1.1.0-rc.0")).toBe("1.1.0-rc.1");
    expect(Releases.target(registryOf({ latest: "1.0.0" }, ["1.0.0"]), "1.0.0-rc.3")).toBe("1.0.0");

    const major = registryOf({ latest: "2.0.0" }, ["1.4.0", "2.0.0"]);
    expect(Releases.target(major, "1.4.0")).toBeUndefined();
    expect(Releases.newerMajor(major, "1.4.0")).toBe("2.0.0");
    expect(Releases.newerMajor(registryOf({ latest: "0.43.1" }, []), "1.0.0-rc.1")).toBeUndefined();
});

test("Circuit offers a release 24 hours after its publication, and not a deprecated one or one above the tag `latest`", () => {
    const release = (version: string, hours: number, deprecated?: string): Release => ({
        version,
        published: NOW - hours * HOUR_MS,
        ...(deprecated ? { deprecated } : {}),
    });
    const target = (latest: string, ...versions: Release[]) => Releases.target(registryOf({ latest }, versions), "1.1.0");

    expect(target("1.2.0", release("1.2.0", 23))).toBeUndefined();
    expect(target("1.2.0", release("1.2.0", 24))).toBe("1.2.0");
    expect(target("1.3.0", release("1.2.0", 30), release("1.3.0", 2))).toBe("1.2.0");
    expect(target("1.3.0", release("1.2.0", 50), release("1.3.0", 30, "it deletes a file"))).toBe("1.2.0");
    expect(target("1.2.0", release("1.2.0", 50), release("1.3.0", 30))).toBe("1.2.0");
    expect(target("1.2.0", { version: "1.2.0" })).toBeUndefined();
});

const DISCARD_PORT = "http://127.0.0.1:9";

const advisory: Advisory = {
    id: "GHSA-test-test-test",
    summary: "A password sent in plain text",
    severity: "critical",
    url: "https://github.com/advisories/GHSA-test-test-test",
    affected: [">= 1.10.0, < 1.16.0", "< 1.9.5"],
    patched: ["1.16.0", "1.9.5"],
};
const releases = registryOf({ latest: "2.0.0", rc: "1.18.0-rc.1" }, [
    "0.43.1",
    "1.9.3",
    "1.9.4",
    "1.9.5",
    "1.10.0",
    "1.15.0",
    "1.15.1",
    "1.16.0",
    "1.17.0",
    "1.18.0-rc.1",
    "2.0.0",
]);
const offered = (current: string, count?: number) =>
    Releases.choices(releases, current, [advisory], count).map((release) => release.version);

test("an advisory is about the versions in its ranges, in the format of GitHub", () => {
    expect(Releases.affecting([advisory], "1.15.1")).toEqual([advisory]);
    expect(Releases.affecting([advisory], "1.9.4")).toEqual([advisory]);
    expect(Releases.affecting([advisory], "1.9.5")).toEqual([]);
    expect(Releases.affecting([advisory], "1.16.0")).toEqual([]);

    expect(Advisories.inRange("= 1.2.3", "1.2.3", Releases.compare)).toBe(true);
    expect(Advisories.inRange("<= 1.0.0", "1.0.0-rc.1", Releases.compare)).toBe(true);
    expect(Advisories.inRange("> 1.0.0, <= 1.1.0", "1.0.0", Releases.compare)).toBe(false);
});

test("update shows the newest versions without a security problem, and always the smallest update", () => {
    expect(offered("1.9.4")).toEqual(["1.17.0", "1.16.0", "1.9.5"]);
    expect(offered("1.9.4", 2)).toEqual(["1.17.0", "1.9.5"]);
    expect(offered("1.15.1")).toEqual(["1.17.0", "1.16.0", "1.9.5"]);
    expect(offered("1.17.0")).toEqual([]);
    expect(Releases.choices(releases, "1.17.0-rc.1", [advisory]).map((release) => release.version)).toEqual(["1.18.0-rc.1", "1.17.0"]);
});

test("if a version has a security problem, a fix does not wait 24 hours, and an older version is the last option", () => {
    const problem = { ...advisory, affected: [">= 1.10.0, < 1.11.0"], patched: ["1.11.0"] };
    const fixed = registryOf({ latest: "1.11.0" }, ["1.8.0", "1.9.0", "1.10.0", { version: "1.11.0", published: NOW }]);
    const offeredFor = (registry: Registry) => Releases.choices(registry, "1.10.0", [problem]).map((release) => release.version);

    expect(offeredFor(fixed)).toEqual(["1.11.0", "1.9.0"]);
    expect(Releases.fixes(fixed, "1.10.0", [problem]).map((release) => release.version)).toEqual(["1.11.0", "1.9.0", "1.8.0"]);
    expect(offeredFor(registryOf({ latest: "1.10.0" }, ["1.8.0", "1.9.0", "1.10.0"]))).toEqual(["1.9.0"]);
    expect(Releases.choices(fixed, "1.10.0")).toEqual([]);

    const waited = registryOf({ latest: "1.12.0" }, ["1.9.0", "1.10.0", "1.11.0", { version: "1.12.0", published: NOW }]);
    expect(offeredFor(waited)).toEqual(["1.11.0", "1.9.0"]);
});

test("Circuit reads only the advisories of its package from GitHub", () => {
    const answer = [
        {
            ghsa_id: "GHSA-aaaa-bbbb-cccc",
            summary: "Something",
            severity: "high",
            html_url: "https://github.com/takodotid/circuit/security/advisories/GHSA-aaaa-bbbb-cccc",
            vulnerabilities: [
                {
                    package: { ecosystem: "npm", name: "@takodotid/circuit" },
                    vulnerable_version_range: "< 1.9.5",
                    patched_versions: "1.9.5",
                },
                { package: { ecosystem: "npm", name: "another" }, vulnerable_version_range: "< 9.0.0", patched_versions: "9.0.0" },
            ],
        },
        { ghsa_id: "GHSA-dddd-eeee-ffff", vulnerabilities: [{ package: { name: "another" } }] },
    ];

    expect(Advisories.parse(answer)).toEqual([
        {
            id: "GHSA-aaaa-bbbb-cccc",
            summary: "Something",
            severity: "high",
            url: "https://github.com/takodotid/circuit/security/advisories/GHSA-aaaa-bbbb-cccc",
            affected: ["< 1.9.5"],
            patched: ["1.9.5"],
        },
    ]);
    expect(Advisories.parse({ message: "API rate limit exceeded" })).toEqual([]);
});

test("Circuit accepts a download only if a release key signed SHA256SUMS", () => {
    const pair = generateKeyPairSync("ed25519");
    const keys = [pair.publicKey.export({ type: "spki", format: "pem" }).toString()];
    const sums = Buffer.from("abc123  circuit-linux-x64\ndef456  circuit-windows-x64.exe\n");
    const signature = sign(null, sums, pair.privateKey).toString("base64");

    expect(Releases.expectedHash(sums, signature, "circuit-windows-x64.exe", keys)).toBe("def456");
    expect(Releases.expectedHash(sums, signature, "circuit-linux-x64", ["not a key", ...keys])).toBe("abc123");
    expect(() => Releases.expectedHash(Buffer.from(`${sums}evil  circuit-linux-x64\n`), signature, "circuit-linux-x64", keys)).toThrow(
        "does not have the signature of Circuit"
    );
    expect(() => Releases.expectedHash(sums, signature, "circuit-linux-x64")).toThrow("does not have the signature of Circuit");
    expect(() => Releases.expectedHash(sums, signature, "circuit-darwin-arm64", keys)).toThrow("has no line for circuit-darwin-arm64");
    expect(Signing.KEYS.length).toBeGreaterThan(0);
});

test("each operating system has its release file", () => {
    expect(Releases.asset("linux", "x64")).toBe("circuit-linux-x64");
    expect(Releases.asset("linux", "arm64")).toBe("circuit-linux-arm64");
    expect(Releases.asset("darwin", "arm64")).toBe("circuit-darwin-arm64");
    expect(Releases.asset("win32", "x64")).toBe("circuit-windows-x64.exe");
    expect(Releases.asset("win32", "arm64")).toBeUndefined();
    expect(Releases.asset("freebsd", "x64")).toBeUndefined();
});

test("`circuit --version` prints only the version, and does not connect to the registry", () => {
    const home = mkdtempSync(join(tmpdir(), "circuit-home-"));
    const { CIRCUIT_LOCAL: _, ...env } = process.env;
    const run = spawnSync("bun", [join(import.meta.dir, "..", "..", "src", "cli", "index.ts"), "--version"], {
        encoding: "utf8",
        env: { ...env, CIRCUIT_HOME: home, HTTPS_PROXY: DISCARD_PORT, HTTP_PROXY: DISCARD_PORT },
    });

    expect(run.stdout).toBe(`${VERSION}\n`);
    expect(run.stderr).toBe("");
    expect(readdirSync(home)).toEqual([]);
    rmSync(home, { recursive: true, force: true });
});
