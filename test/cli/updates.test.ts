import { afterAll, afterEach, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { chmodSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Advisory } from "../../src/cli/advisories";
import { Advisories } from "../../src/cli/advisories";
import { Releases } from "../../src/cli/releases";
import { Signing } from "../../src/cli/signing";
import { VERSION } from "../../src/cli/version";
import { Updates } from "../../src/cli/updates";
import { Versions } from "../../src/cli/versions";
import { Installation } from "../../src/core/installation";
import type { Answer } from "./terminal";
import { CTRL_C, newFolder, removeFolders, screen } from "./terminal";

const MAJOR = Number(VERSION.split(".")[0]);
const NEWER = `${MAJOR}.900.0`;
const MIDDLE = `${MAJOR}.800.0`;
const HOUR_MS = 3_600_000;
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
    versions?: Record<string, { deprecated?: string; hours?: number }>;
    advisories?: Advisory[];
    program?: string;
    sums?: string;
};

/** The npm registry and GitHub, with the status 404 for each part that a test does not give. */
function online({ tags, versions, advisories = [], program, sums }: Registry) {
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

    const time = Object.fromEntries(
        Object.entries(versions ?? {}).map(([version, { hours = 48 }]) => [version, new Date(Date.now() - hours * HOUR_MS).toISOString()])
    );

    const answers: [RegExp, () => Response | undefined][] = [
        [/registry\.npmjs\.org\/@takodotid\/circuit$/, () => (versions ? Response.json({ "dist-tags": tags, versions, time }) : undefined)],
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
    `#!/bin/sh\necho "${name} $* $CIRCUIT_PINNED" >> "${join(home, "ran.txt")}"\nexit ${exitCode}\n`;
const ran = () => (existsSync(join(home, "ran.txt")) ? readFileSync(join(home, "ran.txt"), "utf8") : "");

function install(): void {
    writeFileSync(app, program("previous app"));
    chmodSync(app, 0o755);
    spyOn(Installation, "binary").mockReturnValue(app);
}

const run = (work: () => unknown, answers?: readonly Answer[]) => screen(work, answers, { CIRCUIT_HOME: home, CIRCUIT_PINNED: undefined });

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

const asPackage = () =>
    spyOn(Installation, "packaged").mockReturnValue({ update: "brew upgrade circuit", uninstall: "brew uninstall circuit" });

/** A terminal shows the messages about a newer version, and CI and a file do not get them. */
function terminal(): void {
    const { isTTY } = process.stderr;
    const { CI } = process.env;
    beforeEach(() => {
        Object.assign(process.stderr, { isTTY: true });
        delete process.env.CI;
    });
    afterEach(() => {
        Object.assign(process.stderr, { isTTY });
        if (CI !== undefined) process.env.CI = CI;
    });
}

describe("the check for a newer version", () => {
    terminal();
    const newer = { tags: { latest: NEWER }, versions: { [NEWER]: {} } };
    const check = (expected: string | undefined) => run(async () => expect(await Updates.check()).toBe(expected));

    test("asks the registry again only after one hour, and uses the last answer without a connection", async () => {
        const request = online(newer);
        await run(async () => {
            const first = await Releases.registry();
            expect(first).toMatchObject({ registry: { tags: { latest: NEWER }, releases: [{ version: NEWER }] }, offline: false });
            expect(await Releases.registry()).toEqual(first);
            expect(request.mock.calls.length).toBe(1);

            offline();
            expect(await Releases.registry(true)).toEqual({ ...first, offline: true });
        });
    });

    test("gives the newer version, but not in CI or in a file", async () => {
        online(newer);
        expect((await check(NEWER)).output).toBe("");

        process.env.CI = "true";
        await check(undefined);
        delete process.env.CI;
        Object.assign(process.stderr, { isTTY: false });
        await check(undefined);
    });

    test("does not give a version that is less than 24 hours old, or that has a security problem", async () => {
        online({ tags: { latest: NEWER }, versions: { [NEWER]: { hours: 23 } } });
        await check(undefined);

        home = newFolder();
        online({ ...newer, advisories: [advisory(`>= ${MIDDLE}`)] });
        await check(undefined);
    });

    test("shows a warning without a connection, and the command continues", async () => {
        offline();
        const { output, exitCode } = await check(undefined);
        expect(output).toContain("Circuit cannot connect to the npm registry or to GitHub.");
        expect(exitCode).toBe(0);
    });

    test("tells you that this version is deprecated, and that a new major version is available", async () => {
        const next = `${MAJOR + 1}.0.0`;
        online({ tags: { latest: next }, versions: { [next]: {}, [VERSION]: { deprecated: "it deletes a file" } } });
        const { output } = await check(undefined);
        expect(output).toContain(`Circuit ${VERSION} is deprecated: it deletes a file`);
        expect(output).toContain(`Circuit ${next}, a new major version, is available. This Circuit stays on ${MAJOR}.x.`);
    });
});

describe("the offer of a newer app", () => {
    const LINE = `  warn   Circuit ${NEWER} is available. The app is ${VERSION}. To update it, run: circuit update --app\n`;
    const QUESTION = `? Circuit ${NEWER} is available. The app is ${VERSION}.`;
    const offer = (answers?: readonly Answer[]) => run(() => Updates.offer(NEWER), answers);

    beforeEach(install);
    afterEach(() => setSystemTime());

    test("updates the app, and keeps the previous app if a project uses that version", async () => {
        online({ program: program("new app") });
        const folder = newFolder({ "circuit.ts": "" });
        Versions.pin(folder, VERSION);

        const { output, exitCode } = await run(() => {
            Versions.remember(folder);
            return Updates.offer(NEWER);
        }, ["Update"]);
        expect(output).toContain(`${QUESTION}\n  Update (the version of each project does not change)\n`);
        expect(output).toEndWith(`✔ The app is now Circuit ${NEWER}. The version of each project does not change.\n`);
        expect(exitCode).toBe(0);
        expect(readFileSync(app, "utf8")).toBe(program("new app"));

        const kept = join(home, "versions", VERSION, WINDOWS ? "circuit.exe" : "circuit");
        expect(readFileSync(kept, "utf8")).toBe(program("previous app"));
        if (!WINDOWS) expect([app, kept].map((path) => statSync(path).mode & 0o777)).toEqual([0o755, 0o755]);
    });

    test("does not keep the previous app if no project uses that version", async () => {
        online({ program: program("new app") });
        await offer(["Update"]);
        expect(existsSync(join(home, "versions", VERSION))).toBe(false);
    });

    test.each([
        ["Remind me tomorrow", 1],
        ["Remind me in a week", 7],
    ] as const)("with `%s`, asks again after %i days, and shows one line before that time", async (answer, days) => {
        expect((await offer([answer])).output).toContain(QUESTION);
        expect((await offer([])).output).toBe(LINE);

        setSystemTime(Date.now() + (days * 24 - 1) * HOUR_MS);
        expect((await offer([])).output).toBe(LINE);
        setSystemTime(Date.now() + HOUR_MS);
        expect((await offer([CTRL_C])).output).toContain(QUESTION);
    });

    test("with `Do not ask again`, always shows one line", async () => {
        await offer(["Do not ask again"]);
        setSystemTime(Date.now() + 365 * 24 * HOUR_MS);
        expect((await offer([])).output).toBe(LINE);
        expect(readFileSync(app, "utf8")).toBe(program("previous app"));
    });

    test("with Ctrl-C, asks again after the next command, and does not change the exit code", async () => {
        expect((await offer([CTRL_C])).exitCode).toBe(0);
        expect((await offer([CTRL_C])).output).toContain(QUESTION);
    });

    test("is one line without a terminal, for a package manager, and for the source code", async () => {
        expect((await offer()).output).toBe(LINE);

        asPackage();
        expect((await offer([])).output).toBe(LINE.replace("circuit update --app", "brew upgrade circuit"));

        mock.restore();
        expect((await offer([])).output).toBe(`  warn   Circuit ${NEWER} is available. The app is ${VERSION}.\n`);
    });

    test("keeps the installed app if the new app does not agree with its signed hash, or if GitHub does not have it", async () => {
        online({ program: "a different file", sums: `${"0".repeat(64)}  ${ASSET}\n` });
        const changed = await offer(["Update"]);
        expect(changed.output).toContain(`Circuit cannot install ${NEWER}: ${ASSET} does not match the signed SHA256SUMS of the release.`);
        expect(changed.exitCode).toBe(0);

        online({});
        expect((await offer(["Update"])).output).toContain(`of Circuit ${NEWER}: GitHub sent the status 404`);
        expect(readFileSync(app, "utf8")).toBe(program("previous app"));
    });
});

describe("an app with a security problem", () => {
    const versions = { [VERSION]: {}, [NEWER]: { hours: 1 } };
    const problem = { tags: { latest: NEWER }, versions, advisories: [advisory(`<= ${VERSION}`)] };
    const guard = (answers?: readonly Answer[]) => run(() => Updates.guard(["validate", "--experimental"]), answers);
    const PROBLEM = `Circuit ${VERSION} has a security problem: A password sent in plain text (https://github.com/advisories/GHSA-test-test-test).`;

    beforeEach(install);

    test("runs the command if the problem is in a different version", async () => {
        online({ ...problem, advisories: [advisory(`>= ${NEWER}`)] });
        expect((await guard()).output).toBe("");
    });

    test.skipIf(WINDOWS)("changes after your approval, and the new app runs the command", async () => {
        online({ ...problem, program: program("new app", 3) });
        const { output, exitCode } = await guard([true]);
        expect(output).toContain(`  warn   ${PROBLEM}\n? Change the app to ${NEWER}, which does not have this problem?\n`);
        expect(ran()).toBe("new app validate --experimental \n");
        expect(exitCode).toBe(3);
    });

    test("does not run the command without your approval or without a terminal", async () => {
        online(problem);
        const refused = await guard([false]);
        expect(refused.output).toContain("The command did not run, because the app has a security problem.");
        expect(refused.exitCode).toBe(1);

        const script = await guard();
        expect(script.output).toBe(`${PROBLEM} The command did not run. Run \`circuit update --app\` in a terminal.\n`);
        expect(script.exitCode).toBe(1);
    });

    test("shows a warning and runs the command if there is no correct version, or no connection", async () => {
        const warning = `  warn   ${PROBLEM} Circuit found no version to install without this problem.\n`;
        online({ ...problem, advisories: [advisory("> 0.0.0")] });
        const none = await guard([]);
        expect(none.output).toBe(warning);
        expect(none.exitCode).toBe(0);

        offline();
        expect((await guard([])).output).toBe(warning);
    });

    test("from a package manager stops only after the package manager had 24 hours to get the new version", async () => {
        asPackage();
        online(problem);
        expect((await guard([])).exitCode).toBe(0);

        online({ ...problem, versions: { [NEWER]: { hours: 24 } } });
        const { output, exitCode } = await guard([]);
        expect(output).toBe(`${PROBLEM} The command did not run. To update Circuit, run: brew upgrade circuit\n`);
        expect(exitCode).toBe(1);
    });

    test("from the source code gives a warning with the correct version", async () => {
        mock.restore();
        online(problem);
        expect((await guard([])).output).toBe(`  warn   ${PROBLEM} The problem is not in ${NEWER}.\n`);
    });
});

describe("`circuit update`", () => {
    const versions = { [VERSION]: {}, [MIDDLE]: { deprecated: "use a newer version" }, [NEWER]: {}, [`${MAJOR + 1}.0.0`]: {} };

    test("shows the versions that you can select", async () => {
        online({ versions });
        const { output } = await run(
            async () => expect(await Releases.select({ confirmed: false }, VERSION, "The app")).toBe(MIDDLE),
            [MIDDLE]
        );
        expect(output).toContain(`The app uses Circuit ${VERSION}.\nThe changes are at https://github.com/takodotid/circuit/releases.`);
        expect(output).toContain(
            [
                "? Select a version.",
                `  ${NEWER} (recommended)`,
                `  ${MIDDLE} (nearest to your version, with the smallest changes, deprecated: use a newer version)`,
                `  Stay on ${VERSION}`,
                "",
            ].join("\n")
        );

        await run(async () => expect(await Releases.select({ confirmed: false }, VERSION, "The app")).toBeUndefined(), ["Stay on"]);
    });

    test("gets the recommended version with `--confirm`, and needs it in a script", async () => {
        online({ versions });
        await run(async () => expect(await Releases.select({ confirmed: true }, VERSION, "The app")).toBe(NEWER));

        online({ versions: { ...versions, [NEWER]: { hours: 2 } } });
        await run(async () => expect(await Releases.select({ confirmed: true }, VERSION, "The app")).toBe(MIDDLE));

        const script = await run(() => Releases.select({ confirmed: false }, VERSION, "The app"));
        expect(script.output).toContain(
            "Circuit did not update. Without a terminal, add `--confirm` to get the recommended version, or `--latest` to get the latest version."
        );
        expect(script.exitCode).toBe(1);
    });

    test("does not let you stay on a version with a security problem", async () => {
        online({ versions, advisories: [advisory(`< ${NEWER}`)] });
        const { output } = await run(() => Releases.select({ confirmed: false }, VERSION, "This project"), [NEWER]);
        expect(output).toContain("Mandatory update\n");
        expect(output).toContain(
            "This version has a security problem. An update is mandatory:\nA password sent in plain text (critical): "
        );
        expect(output).toContain(`? Select a version without the problem.\n  ${NEWER} (recommended)\n`);
        expect(output).not.toContain("Stay on");
    });

    test("tells you if the version is the latest, also if it has a security problem", async () => {
        online({ versions: { [VERSION]: {} } });
        const newest = await run(() => Releases.select({ confirmed: false }, VERSION, "The app"));
        expect(newest.output).toBe(`✔ The app uses Circuit ${VERSION}, the latest version of ${MAJOR}.x.\n`);

        online({ versions: { [VERSION]: {} }, advisories: [advisory(`<= ${VERSION}`)] });
        const problem = await run(() => Releases.select({ confirmed: false }, VERSION, "The app"));
        expect(problem.output).toContain(
            `which has the security problem GHSA-test-test-test. No version of ${MAJOR}.x fixes this problem at this time.`
        );
        expect(problem.exitCode).toBe(1);
    });

    test("needs a connection to the registry", async () => {
        for (const request of [offline, () => online({})]) {
            request();
            const { output, exitCode } = await run(() => Releases.select({ confirmed: false }, VERSION, "The app"));
            expect(output).toContain("Circuit cannot connect to the npm registry to find the latest version.");
            expect(exitCode).toBe(1);
        }
    });

    test("tells you about a release that is less than 24 hours old, and uses it if you write its version", async () => {
        online({ versions: { [VERSION]: {}, [NEWER]: { hours: 2 } } });
        const { output } = await run(
            async () => expect(await Releases.select({ confirmed: false }, VERSION, "The app")).toBeUndefined(),
            []
        );
        expect(output).toContain(
            `✔ The app uses Circuit ${VERSION}. Circuit ${NEWER} is the latest version, but it is less than 24 hours old. Circuit does not recommend it before that time. To use it immediately, add \`--latest\`.`
        );

        await run(async () => expect(await Releases.select({ version: `v${NEWER}`, confirmed: false }, VERSION, "The app")).toBe(NEWER));
    });

    test("gets the latest version with `--latest`, also if it is less than 24 hours old", async () => {
        const latest = (answers?: readonly Answer[]) =>
            run(async () => expect(await Releases.select({ latest: true, confirmed: false }, VERSION, "The app")).toBe(NEWER), answers);

        online({ versions });
        expect((await latest()).output).not.toContain("24 hours");

        online({ versions: { ...versions, [NEWER]: { hours: 2 } } });
        expect((await latest()).output).toContain(`warn   Circuit ${NEWER} is less than 24 hours old.`);

        online({ versions: { ...versions, [NEWER]: { hours: 2 } }, tags: { latest: MIDDLE } });
        const stopped = await run(async () =>
            expect(await Releases.select({ latest: true, confirmed: false }, VERSION, "The app")).toBeUndefined()
        );
        expect(stopped.output).toBe(`✔ The app uses Circuit ${VERSION}, the latest version of ${MAJOR}.x.\n`);
    });

    test("with `--latest`, gives an error for a second version, and if no version fixes the security problem", async () => {
        online({ versions: { [VERSION]: {} }, advisories: [advisory(`<= ${VERSION}`)] });
        const problem = await run(() => Releases.select({ latest: true, confirmed: false }, VERSION, "The app"));
        expect(problem.output).toContain("which has the security problem GHSA-test-test-test.");
        expect(problem.exitCode).toBe(1);

        const two = await run(() => Releases.select({ version: NEWER, latest: true, confirmed: false }, VERSION, "The app"));
        expect(two.output).toContain("Write a version or `--latest`, and not the two together.");
    });

    test("accepts an older version, and tells you why it cannot use a version", async () => {
        online({ versions: { ...versions, [`${MAJOR}.0.0`]: {} }, advisories: [advisory(`= ${MIDDLE}`)] });
        const exact = (version: string) =>
            run(async () => expect(await Releases.select({ version, confirmed: false }, VERSION, "The app")).toBeUndefined());

        await run(async () =>
            expect(await Releases.select({ version: `${MAJOR}.0.0`, confirmed: false }, VERSION, "The app")).toBe(`${MAJOR}.0.0`)
        );
        expect((await exact(VERSION)).output).toBe(`✔ The app uses Circuit ${VERSION}.\n`);
        expect((await exact(`${MAJOR}.1.999`)).output).toContain(`There is no Circuit ${MAJOR}.1.999.`);
        expect((await exact(`${MAJOR + 1}.0.0`)).output).toContain(`changes it only to a version of ${MAJOR}.x.`);
        expect((await exact(MIDDLE)).output).toContain(`Circuit ${MIDDLE} has the security problem GHSA-test-test-test.`);
    });

    test("replaces the installed app", async () => {
        install();
        online({ versions, program: program("new app") });
        const { output } = await run(() => Updates.select({ confirmed: true }));
        expect(output).toContain(`✔ The app is now Circuit ${NEWER}. The version of each project does not change.\n`);
        expect(readFileSync(app, "utf8")).toBe(program("new app"));

        online({ versions, program: program("middle app") });
        await run(() => Updates.select({ version: MIDDLE, confirmed: false }));
        expect(readFileSync(app, "utf8")).toBe(program("middle app"));
    });

    test("does not install an app that updates automatically", async () => {
        install();
        const { output, exitCode } = await run(() => Updates.select({ version: "1.9.0", confirmed: false }));
        expect(output).toContain("Circuit 1.9.0 updates automatically, thus the app does not stay on that version.");
        expect(exitCode).toBe(1);
    });

    test("does not replace an app from the source code or from a package manager", async () => {
        const source = await run(() => Updates.select({ confirmed: true }));
        expect(source.output).toContain("This Circuit runs from its source code. Update the source code, for example with `git pull`.");
        expect(source.exitCode).toBe(1);

        install();
        spyOn(Installation, "packaged").mockReturnValue({ update: "brew upgrade circuit", uninstall: "" });
        const packaged = await run(() => Updates.select({ confirmed: true }));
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

    test.skipIf(WINDOWS)("gives the exit code 130 if Ctrl-C stops the command", async () => {
        install();
        online({ program: "#!/bin/sh\nkill -INT $$\n" });
        expect((await run(() => Versions.run(project(MIDDLE), ["studio"]))).exitCode).toBe(130);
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

    test.skipIf(WINDOWS)("runs with a warning if no version is without the security problem", async () => {
        install();
        online({ versions: { [MIDDLE]: {} }, advisories: [advisory("> 0.0.0")], program: program("project app") });
        const { output, exitCode } = await run(() => Versions.run(project(MIDDLE), ["validate"]));
        expect(output).toContain("Circuit found no version to install without this problem.");
        expect(ran()).toBe("project app validate 1\n");
        expect(exitCode).toBe(0);
    });

    test.skipIf(WINDOWS)("is this app in a second process if something comes after the command", async () => {
        install();
        online({});
        const after = async () => console.log("after the command");
        const { output } = await run(() => Versions.run(project(VERSION), ["validate"], after));
        expect(output).toBe("after the command\n");
        expect(ran()).toBe("previous app validate 1\n");
    });

    test("stops the command if you do not select a version without the security problem", async () => {
        install();
        online({ advisories: [advisory(`<= ${MIDDLE}`)] });
        spyOn(Releases, "select").mockResolvedValue(undefined);
        const { output, exitCode } = await run(() => Versions.run(project(MIDDLE), ["validate"]), []);
        expect(output).toContain("The command did not run, because the project uses a version with a security problem.");
        expect(exitCode).toBe(1);
    });

    test.skipIf(WINDOWS)("uses the installed app if you select the version of the app", async () => {
        install();
        spyOn(Releases, "select").mockResolvedValue(VERSION);
        const folder = project(`${MAJOR}.0.0`);
        await run(async () => expect(await Versions.updateProject(folder, { confirmed: true })).toBe(VERSION));
        expect(ran()).toBe(`previous app setup ${folder} 1\n`);
        expect(Versions.pinned(folder)).toBe(VERSION);
    });
});

describe("the message about a newer version", () => {
    const { isTTY } = process.stderr;
    const onTerminal = (work: () => unknown, environment: Record<string, string | undefined> = {}) =>
        screen(work, [], { CIRCUIT_HOME: home, CIRCUIT_PINNED: undefined, CI: undefined, ...environment });
    const newest = { tags: { latest: NEWER }, versions: { [NEWER]: {} } };
    const older = () => {
        const folder = newFolder({ "circuit.ts": "" });
        Versions.pin(folder, MIDDLE);
        return folder;
    };

    beforeEach(() => void Object.assign(process.stderr, { isTTY: true }));
    afterEach(() => void Object.assign(process.stderr, { isTTY }));

    test.skipIf(WINDOWS)("comes after the command, asks no question, and does not change the project", async () => {
        install();
        online({ ...newest, program: program("project app", 4) });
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
        online(newest);
        expect((await onTerminal(() => Versions.notify(NEWER))).output).toBe("");

        online({ ...newest, advisories: [advisory(`>= ${NEWER}`)] });
        const later = () => Versions.notify(MIDDLE);
        expect((await onTerminal(later, { CIRCUIT_HOME: newFolder() })).output).toBe("");
    });

    test("does not come in CI, in a file, or without a connection", async () => {
        online(newest);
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
