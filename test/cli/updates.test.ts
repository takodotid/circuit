import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { chmodSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Advisory } from "../../src/cli/advisories";
import { Advisories } from "../../src/cli/advisories";
import { Releases } from "../../src/cli/releases";
import { Signing } from "../../src/cli/signing";
import { VERSION } from "../../src/cli/version";
import { Versions } from "../../src/cli/versions";
import { Installation } from "../../src/core/installation";
import type { Answer } from "./terminal";
import { newFolder, removeFolders, screen } from "./terminal";

const MAJOR = Number(VERSION.split(".")[0]);
const NEWER = `${MAJOR}.900.0`;
const MIDDLE = `${MAJOR}.800.0`;
const WINDOWS = process.platform === "win32";
const ASSET = Releases.asset()!;

const pair = generateKeyPairSync("ed25519");
const { KEYS } = Signing;

const advisory = (affected: string, patched: string[] = [NEWER]): Advisory => ({
    id: "GHSA-test-test-test",
    summary: "A password sent in plain text",
    severity: "critical",
    url: "https://github.com/advisories/GHSA-test-test-test",
    affected: [affected],
    patched,
});

type Registry = {
    tags?: Record<string, string>;
    deprecated?: string;
    versions?: Record<string, { deprecated?: string }>;
    advisories?: Advisory[];
    program?: string;
    sums?: string;
};

/** The npm registry and GitHub, with the status 404 for each part that a test does not give. */
function online({ tags, deprecated, versions, advisories = [], program, sums }: Registry) {
    const file = program ?? "";
    const signed = sums ?? `${createHash("sha256").update(file).digest("hex")}  ${ASSET}\n`;
    const github = advisories.map((each) => ({
        ghsa_id: each.id,
        summary: each.summary,
        severity: each.severity,
        html_url: each.url,
        vulnerabilities: [
            {
                package: { name: Releases.PACKAGE },
                vulnerable_version_range: each.affected.join(", "),
                patched_versions: each.patched.join(", "),
            },
        ],
    }));

    const answers: [RegExp, () => Response | undefined][] = [
        [/dist-tags$/, () => (tags ? Response.json(tags) : undefined)],
        [/circuit\/\d+\.\d+\.\d+$/, () => (deprecated ? Response.json({ deprecated }) : undefined)],
        [/registry\.npmjs\.org\/@takodotid\/circuit$/, () => (versions ? Response.json({ versions }) : undefined)],
        [/security-advisories/, () => Response.json(github)],
        [/SHA256SUMS$/, () => (program === undefined ? undefined : new Response(signed))],
        [/SHA256SUMS\.sig$/, () => new Response(sign(null, Buffer.from(signed), pair.privateKey).toString("base64"))],
        [new RegExp(`${ASSET}$`), () => (program === undefined ? undefined : new Response(file))],
    ];
    const answer = async (url: unknown) =>
        answers.find(([address]) => address.test(String(url)))?.[1]() ?? new Response("not found", { status: 404 });
    return spyOn(globalThis, "fetch").mockImplementation(answer as typeof fetch);
}

const offline = () => spyOn(globalThis, "fetch").mockRejectedValue(new Error("no connection"));

let home = "";
let app = "";

/** An installed app, which writes its arguments in a file. */
const program = (name: string, exitCode = 0) =>
    `#!/bin/sh\necho "${name} $* $CIRCUIT_UPDATED$CIRCUIT_PINNED" >> "${join(home, "ran.txt")}"\nexit ${exitCode}\n`;
const ran = () => (existsSync(join(home, "ran.txt")) ? readFileSync(join(home, "ran.txt"), "utf8") : "");

function install(): void {
    writeFileSync(app, program("previous app"));
    chmodSync(app, 0o755);
    spyOn(Installation, "binary").mockReturnValue(app);
}

const run = (work: () => unknown, answers?: readonly Answer[]) =>
    screen(work, answers, { CIRCUIT_HOME: home, CIRCUIT_UPDATED: undefined, CIRCUIT_PINNED: undefined });

beforeEach(() => {
    home = newFolder({ "bin/other": "" });
    app = join(home, "bin", "circuit");
    Object.assign(Signing, { KEYS: [pair.publicKey.export({ type: "spki", format: "pem" }).toString()] });
});
afterEach(() => {
    mock.restore();
    Object.assign(Signing, { KEYS });
});
afterAll(removeFolders);

describe("the check for a newer version", () => {
    test("asks the registry again only after 30 seconds, and uses the last answer without a connection", async () => {
        const request = online({ tags: { latest: NEWER } });
        await run(async () => {
            expect(await Releases.latest()).toEqual({ latest: { tags: { latest: NEWER } }, offline: false });
            const requests = request.mock.calls.length;
            expect((await Releases.latest()).offline).toBe(false);
            expect(request.mock.calls.length).toBe(requests);

            offline();
            expect(await Releases.latest(true)).toEqual({ latest: { tags: { latest: NEWER } }, offline: true });
        });
    });

    test("ignores the last answer of a different version of Circuit", async () => {
        offline();
        writeFileSync(join(home, "latest.json"), JSON.stringify({ checked: Date.now(), version: "0.0.1", latest: { tags: {} } }));
        await run(async () => expect(await Releases.latest()).toEqual({ offline: true }));
    });

    test("shows a warning without a connection, and the command continues", async () => {
        offline();
        const { output, exitCode } = await run(() => Releases.check(["validate"]));
        expect(output).toContain("Circuit cannot connect to the npm registry or to GitHub.");
        expect(exitCode).toBe(0);
    });

    test("tells you that this version is deprecated, and that a new major version is available", async () => {
        online({ tags: { latest: `${MAJOR + 1}.0.0` }, deprecated: "it deletes a file" });
        const { output } = await run(() => Releases.check(["validate"]));
        expect(output).toContain(`Circuit ${VERSION} is deprecated: it deletes a file`);
        expect(output).toContain(`Circuit ${MAJOR + 1}.0.0, a new major version, is available. This Circuit stays on ${MAJOR}.x.`);
    });

    test("does not update an app from a package manager or from the source code", async () => {
        online({ tags: { latest: NEWER } });
        const source = await run(() => Releases.check(["validate"]));
        expect(source.output).toBe(`  warn   Circuit ${NEWER} is available, and this is ${VERSION}.\n`);

        install();
        spyOn(Installation, "packaged").mockReturnValue({ update: "brew upgrade circuit", uninstall: "brew uninstall circuit" });
        const packaged = await run(() => Releases.check(["validate"]));
        expect(packaged.output).toEndWith(`and this is ${VERSION}. To update it, run: brew upgrade circuit\n`);
    });

    test("does not offer a version with a security problem", async () => {
        online({ tags: { latest: NEWER }, advisories: [advisory(`>= ${MIDDLE}`)] });
        expect((await run(() => Releases.check(["validate"]))).output).toBe("");
    });

    test.skipIf(WINDOWS)("updates the installed app, and runs the command again with the new app", async () => {
        install();
        online({ tags: { latest: NEWER }, program: program("new app", 3) });
        const { output, exitCode } = await run(() => Releases.check(["validate", "--experimental"]));
        expect(output).toContain(`✔ Circuit updated the app to ${NEWER}. The version of each project does not change.`);
        expect(ran()).toBe("new app validate --experimental 1\n");
        expect(exitCode).toBe(3);
        expect(statSync(app).mode & 0o777).toBe(0o755);
    });

    test("keeps the installed app if the new app does not agree with its signed hash, or if GitHub does not have it", async () => {
        install();
        online({ tags: { latest: NEWER }, program: "a different file", sums: `${"0".repeat(64)}  ${ASSET}\n` });
        const changed = await run(() => Releases.check(["validate"]));
        expect(changed.output).toContain(
            `Circuit ${NEWER} is available, but Circuit cannot install it: ${ASSET} does not match the signed SHA256SUMS of the release.`
        );
        expect(changed.exitCode).toBe(0);

        online({ tags: { latest: NEWER } });
        const missing = await run(() => Releases.check(["validate"]));
        expect(missing.output).toContain(`of Circuit ${NEWER}: GitHub sent the status 404`);
        expect(readFileSync(app, "utf8")).toBe(program("previous app"));
    });

    test.skipIf(WINDOWS)("stops if the new app does not start", async () => {
        install();
        online({ tags: { latest: NEWER }, program: "#!/no/such/program\n" });
        const { output, exitCode } = await run(() => Releases.check(["validate"]));
        expect(output).toContain(`Circuit ${NEWER} did not start: `);
        expect(exitCode).toBe(1);
    });
});

describe("`circuit update`", () => {
    const versions = { [VERSION]: {}, [MIDDLE]: { deprecated: "use a newer version" }, [NEWER]: {}, [`${MAJOR + 1}.0.0`]: {} };

    test("shows the versions that you can select", async () => {
        online({ versions });
        const { output } = await run(async () => expect(await Releases.pick(VERSION, false, "The app")).toBe(MIDDLE), [MIDDLE]);
        expect(output).toContain(`The app uses Circuit ${VERSION}.\nThe changes are at https://github.com/takodotid/circuit/releases.`);
        expect(output).toContain(
            [
                "? Select a version.",
                `  ${NEWER} (newest)`,
                `  ${MIDDLE} (nearest to your version, with the smallest changes, deprecated: use a newer version)`,
                `  Stay on ${VERSION}`,
                "",
            ].join("\n")
        );

        await run(async () => expect(await Releases.pick(VERSION, false, "The app")).toBeUndefined(), ["Stay on"]);
    });

    test("gets the newest version with `--confirm`, and needs it in a script", async () => {
        online({ versions });
        await run(async () => expect(await Releases.pick(VERSION, true, "The app")).toBe(NEWER));

        const script = await run(() => Releases.pick(VERSION, false, "The app"));
        expect(script.output).toContain("Circuit did not update. Without a terminal, add `--confirm` to get the newest version.");
        expect(script.exitCode).toBe(1);
    });

    test("does not let you stay on a version with a security problem", async () => {
        online({ versions, advisories: [advisory(`< ${NEWER}`)] });
        const { output } = await run(() => Releases.pick(VERSION, false, "This project"), [NEWER]);
        expect(output).toContain("Mandatory update\n");
        expect(output).toContain(
            "This version has a security problem. An update is mandatory:\nA password sent in plain text (critical): "
        );
        expect(output).toContain(`? Select a version without the problem.\n  ${NEWER} (newest)\n`);
        expect(output).not.toContain("Stay on");
    });

    test("tells you if the version is the newest, also if it has a security problem", async () => {
        online({ versions: { [VERSION]: {} } });
        const newest = await run(() => Releases.pick(VERSION, false, "The app"));
        expect(newest.output).toBe(`✔ The app uses Circuit ${VERSION}, the newest version of ${MAJOR}.x.\n`);

        online({ versions: { [VERSION]: {} }, advisories: [advisory(`<= ${VERSION}`)] });
        const problem = await run(() => Releases.pick(VERSION, false, "The app"));
        expect(problem.output).toContain(
            `which has the security problem GHSA-test-test-test. No version of ${MAJOR}.x fixes this problem at this time.`
        );
        expect(problem.exitCode).toBe(1);
    });

    test("needs a connection to the registry", async () => {
        for (const request of [offline, () => online({})]) {
            request();
            const { output, exitCode } = await run(() => Releases.pick(VERSION, false, "The app"));
            expect(output).toContain("Circuit cannot connect to the npm registry to find the newest version.");
            expect(exitCode).toBe(1);
        }
    });

    test("replaces the installed app", async () => {
        install();
        online({ versions, program: program("new app") });
        const { output } = await run(async () => expect(await Releases.updateApp(true)).toBe(NEWER));
        expect(output).toBe(`✔ Circuit updated the app to ${NEWER}.\n`);
        expect(readFileSync(app, "utf8")).toBe(program("new app"));

        online({ versions: {} });
        await run(async () => expect(await Releases.updateApp(true)).toBeUndefined());
    });

    test("does not replace an app from the source code or from a package manager", async () => {
        const source = await run(() => Releases.updateApp(true));
        expect(source.output).toContain("This Circuit runs from its source code. Update the source code, for example with `git pull`.");
        expect(source.exitCode).toBe(1);

        install();
        spyOn(Installation, "packaged").mockReturnValue({ update: "brew upgrade circuit", uninstall: "" });
        const packaged = await run(() => Releases.updateApp(true));
        expect(packaged.output).toContain("A package manager installed this Circuit. To update it, run: brew upgrade circuit");
        expect(packaged.exitCode).toBe(1);
    });
});

/** Windows does not replace a program while the program runs, thus Circuit first gives it a different name. */
test("on Windows, the previous app gets the end `.old`, and the next command removes it", async () => {
    install();
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    try {
        Releases.replace(app, Buffer.from("second"));
        Releases.replace(app, Buffer.from("third"));
    } finally {
        Object.defineProperty(process, "platform", platform);
    }
    expect(readFileSync(app, "utf8")).toBe("third");
    expect(readFileSync(`${app}.old`, "utf8")).toBe("second");

    Releases.tidy();
    expect(readdirSync(join(home, "bin")).sort()).toEqual(["circuit", "other"]);
});

describe("the version of a project", () => {
    const project = (version: string) => {
        const folder = newFolder({ "circuit.ts": "" });
        Versions.pin(folder, version);
        return folder;
    };

    test.skipIf(WINDOWS)("starts after a download, with the same arguments and the same exit code", async () => {
        install();
        online({ program: program("project app", 4) });
        const folder = project(MIDDLE);
        const first = await run(() => Versions.run(folder, ["validate"]));
        expect(ran()).toBe("project app validate 1\n");
        expect(first.exitCode).toBe(4);

        offline();
        await run(() => Versions.run(folder, ["diff"]));
        expect(ran()).toBe("project app validate 1\nproject app diff 1\n");
    });

    test.skipIf(WINDOWS)("is downloaded without a question in a terminal, and the project keeps it", async () => {
        install();
        online({ program: program("project app") });
        const folder = project(MIDDLE);
        const { output, exitCode } = await run(() => Versions.run(folder, ["validate"]), []);
        expect(output).toBe(`◇  Download Circuit ${MIDDLE}\n`);
        expect(ran()).toBe("project app validate 1\n");
        expect(Versions.pinned(folder)).toBe(MIDDLE);
        expect(exitCode).toBe(0);
    });

    test("is this app if the versions are the same", async () => {
        install();
        online({});
        expect((await run(() => Versions.run(project(VERSION), ["validate"]))).output).toBe("");
        await run(() => {
            expect(Versions.started()).toBe(false);
            process.env[Versions.RUNNING] = "1";
            expect(Versions.started()).toBe(true);
        });
    });

    test.skipIf(WINDOWS)("stops the command if it does not start", async () => {
        install();
        online({ program: "#!/no/such/program\n" });
        const { output, exitCode } = await run(() => Versions.run(project(MIDDLE), ["validate"]));
        expect(output).toContain(`Circuit ${MIDDLE} did not start: `);
        expect(exitCode).toBe(1);
    });

    test.skipIf(WINDOWS)("changes to a version without a security problem before the command runs", async () => {
        install();
        const versions = { [MIDDLE]: {}, [NEWER]: {} };
        online({ versions, advisories: [advisory(`<= ${MIDDLE}`)], program: program("new app") });
        const folder = project(MIDDLE);
        const { output } = await run(() => Versions.run(folder, ["validate"]), [NEWER]);
        expect(output).toContain(`✔ This project uses Circuit ${NEWER}. Commit .circuit/version.`);
        expect(Versions.pinned(folder)).toBe(NEWER);
        expect(ran()).toBe(`new app setup ${folder} 1\nnew app validate 1\n`);
    });

    test("stops the command if you do not select a version without the security problem", async () => {
        install();
        online({ advisories: [advisory(`<= ${MIDDLE}`)] });
        spyOn(Releases, "pick").mockResolvedValue(undefined);
        const { output, exitCode } = await run(() => Versions.run(project(MIDDLE), ["validate"]), []);
        expect(output).toContain("The command did not run, because the project uses a version with a security problem.");
        expect(exitCode).toBe(1);
    });

    test.skipIf(WINDOWS)("uses the installed app if you select the version of the app", async () => {
        install();
        spyOn(Releases, "pick").mockResolvedValue(VERSION);
        const folder = project(`${MAJOR}.0.0`);
        await run(async () => expect(await Versions.updateProject(folder, true)).toBe(VERSION));
        expect(ran()).toBe(`previous app setup ${folder} 1\n`);
        expect(Versions.pinned(folder)).toBe(VERSION);
    });
});

describe("the message about a newer version", () => {
    const { isTTY } = process.stderr;
    const onTerminal = (work: () => unknown, environment: Record<string, string | undefined> = {}) =>
        screen(work, [], { CIRCUIT_HOME: home, CIRCUIT_UPDATED: undefined, CIRCUIT_PINNED: undefined, CI: undefined, ...environment });
    const older = () => {
        const folder = newFolder({ "circuit.ts": "" });
        Versions.pin(folder, MIDDLE);
        return folder;
    };

    beforeEach(() => void Object.assign(process.stderr, { isTTY: true }));
    afterEach(() => void Object.assign(process.stderr, { isTTY }));

    test.skipIf(WINDOWS)("comes after the command, asks no question, and does not change the project", async () => {
        install();
        online({ tags: { latest: NEWER }, program: program("project app", 4) });
        const folder = older();
        const { output, exitCode } = await onTerminal(() => Versions.run(folder, ["validate"]));

        expect(output.trim().split("\n")).toEqual([
            `◇  Download Circuit ${MIDDLE}`,
            "",
            `╭${"─".repeat(79)}╮`,
            `│ ${`An update is available for this project: ${MIDDLE} → ${NEWER}`.padEnd(77)} │`,
            `│ The changes are at https://github.com/takodotid/circuit/releases/tag/v${NEWER} │`,
            `│ ${"To update the project, run: circuit update".padEnd(77)} │`,
            `╰${"─".repeat(79)}╯`,
        ]);
        expect(ran()).toBe("project app validate 1\n");
        expect(Versions.pinned(folder)).toBe(MIDDLE);
        expect(exitCode).toBe(4);
    });

    test("does not come for the newest version, or for a version with a security problem", async () => {
        online({ tags: { latest: NEWER } });
        expect((await onTerminal(() => Versions.notify(NEWER))).output).toBe("");

        online({ tags: { latest: NEWER }, advisories: [advisory(`>= ${NEWER}`)] });
        const later = () => Versions.notify(MIDDLE);
        expect((await onTerminal(later, { CIRCUIT_HOME: newFolder() })).output).toBe("");
    });

    test("does not come in CI, in a file, or without a connection", async () => {
        online({ tags: { latest: NEWER } });
        expect((await onTerminal(() => Versions.notify(MIDDLE), { CI: "true" })).output).toBe("");

        Object.assign(process.stderr, { isTTY: false });
        expect((await onTerminal(() => Versions.notify(MIDDLE))).output).toBe("");

        Object.assign(process.stderr, { isTTY: true });
        offline();
        expect((await onTerminal(() => Versions.notify(MIDDLE))).output).toBe("");
    });
});

test("Circuit keeps the answer of GitHub about security problems for the next command", async () => {
    online({ advisories: [advisory(`< ${NEWER}`)] });
    expect(await Advisories.read(home)).toEqual({ advisories: [advisory(`< ${NEWER}`)], offline: false });

    offline();
    expect(await Advisories.read(home)).toEqual({ advisories: [advisory(`< ${NEWER}`)], offline: false });

    spyOn(globalThis, "fetch").mockImplementation((async () => new Response("", { status: 403 })) as unknown as typeof fetch);
    expect(await Advisories.read(home, true)).toEqual({ advisories: [advisory(`< ${NEWER}`)], offline: true });
});
