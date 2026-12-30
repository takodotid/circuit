import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const installer = join(import.meta.dir, "..", "..", "docs", "public", "install");
const scratch = mkdtempSync(join(tmpdir(), "circuit-install-script-"));

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

type Computer = { system: string; processor: string; rosetta?: boolean; tags?: string; installed?: string };

const install = ({ system, processor, rosetta, tags = "", installed }: Computer, environment: Record<string, string> = {}) => {
    const home = mkdtempSync(join(scratch, "home-"));
    const programs = join(home, "programs");
    const app = join(home, ".local", "bin");
    const write = (folder: string, name: string, script: string) => {
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, name), `#!/bin/sh\n${script}\n`);
        chmodSync(join(folder, name), 0o755);
    };
    write(programs, "uname", `[ "$1" = -s ] && echo ${system} || echo ${processor}`);
    write(programs, "sysctl", `echo ${rosetta ? 1 : 0}`);
    write(programs, "ssh-keygen", "exit 1");
    write(programs, "curl", `case "$*" in *registry.npmjs.org*) echo '${tags}' ;; *) exit 1 ;; esac`);
    if (installed) write(app, "circuit", `echo ${installed}`);

    const run = spawnSync("sh", [installer], {
        cwd: home,
        encoding: "utf8",
        env: { HOME: home, SHELL: "/bin/sh", PATH: `${programs}:${app}:/usr/bin:/bin`, CIRCUIT_NO_SETUP: "1", ...environment },
    });
    return run.stdout + run.stderr;
};

describe.skipIf(process.platform === "win32")("the installer for macOS and Linux", () => {
    test("the installer selects the stable release", () => {
        const output = install({ system: "Linux", processor: "x86_64", tags: '{"latest":"1.6.3","rc":"1.7.0-rc.1"}' });
        expect(output).toContain("circuit-linux-x64 for Circuit 1.6.3");
    });

    test("the installer selects the release candidate while the stable release is 0.x", () => {
        const output = install({ system: "Linux", processor: "aarch64", tags: '{"latest":"0.9.2","rc":"1.0.0-rc.3"}' });
        expect(output).toContain("circuit-linux-arm64 for Circuit 1.0.0-rc.3");
    });

    test("the installer selects the ARM64 binary in a Rosetta shell", () => {
        const version = { CIRCUIT_VERSION: "1.6.3" };
        expect(install({ system: "Darwin", processor: "x86_64", rosetta: true }, version)).toContain("circuit-darwin-arm64");
        expect(install({ system: "Darwin", processor: "x86_64" }, version)).toContain("circuit-darwin-x64");
    });

    test("without a terminal, the installer does not update an app", () => {
        const output = install({ system: "Linux", processor: "x86_64", installed: "1.5.0" }, { CIRCUIT_VERSION: "1.6.3" });
        expect(output).toContain("The installer did not change Circuit 1.5.0.");
        expect(output).not.toContain("cannot download");
    });

    test("the installer stops on a different system or processor", () => {
        expect(install({ system: "FreeBSD", processor: "x86_64" })).toContain(
            "The installer stopped. This installer is for macOS and Linux."
        );
        expect(install({ system: "Linux", processor: "riscv64" })).toContain("Circuit does not run on riscv64 processors.");
    });
});
