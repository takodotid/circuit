// A 10G port of a QFX5100 comes up as `ge-` or `xe-` by the module in its cage, and Circuit turns off the one its `speed` doesn't pick. `diff` warns where the two disagree.

import { afterAll, beforeAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectCommands } from "../../src/cli/project-commands";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { JunosModules } from "../../src/platforms/junos/modules";
import { PathCheck } from "../../src/transport/path-check";
import { Fixtures } from "../fixtures";

const platform = Platforms.get("junos");
const aggregationSwitch = Fixtures.device("platforms--example-aggregation-switch");

/** `show chassis pic fpc-slot 0 pic-slot 0 | display xml`, as a QFX5100-48S-6Q on 21.4R3-S8.5 printed it, with the modules given by port number. An empty cage is left out. */
const pic = (modules: Record<number, string>) => `<rpc-reply xmlns:junos="http://xml.juniper.net/junos/21.4R0/junos">
    <fpc-information junos:style="pic-style-detail">
        <fpc>
            <pic-detail>
                <slot>0</slot>
                <pic-slot>0</pic-slot>
                <pic-type>48x10G-6x40G</pic-type>
                <asic-type></asic-type>
                <state>Online</state>
                <pic-version>2.23</pic-version>
                <up-time junos:seconds="32771">9 hours, 6 minutes, 11 seconds</up-time>
                <port-information>${Object.entries(modules)
                    .map(
                        ([number, type]) => `
                    <port>
                        <port-number>${number}</port-number>
                        <cable-type>${type}</cable-type>
                        <fiber-mode>n/a</fiber-mode>
                        <sfp-vendor-name>OEM             </sfp-vendor-name>
                        <sfp-vendor-pno>SFP-GE-T        </sfp-vendor-pno>
                        <sfp-msa-version>SFF-8472 ver 9.5</sfp-msa-version>
                        <wavelength>n/a</wavelength>
                        <sfp-vendor-fw-ver>0.0</sfp-vendor-fw-ver>
                        <sfp-jnpr-ver> </sfp-jnpr-ver>
                    </port>`
                    )
                    .join("")}
                </port-information>
            </pic-detail>
        </fpc>
    </fpc-information>
    <cli>
        <banner>{master:0}</banner>
    </cli>
</rpc-reply>
`;

/** The switch with only these ports. `10g-1` is cage 0, and `40g-1` cage 48. */
const withPorts = (ethernet: Record<string, object>) => ({ ...aggregationSwitch, interfaces: { ethernet } }) as Device;

test("a 10G module in a port with speed 1g, and a 1G module in a port without speed, are warned about", () => {
    const device = withPorts({ "10g-1": { speed: "1g" }, "10g-2": {}, "10g-3": { speed: "1g" }, "10g-4": {} });
    const modules = { 0: "10GBASE ACU 3M", 1: "GIGE 1000T", 2: "10GBASE LR", 3: "GIGE 1000SX" };

    expect(JunosModules.misfits(device, pic(modules))).toEqual([
        "port 10g-1: speed is 1g, but its module is a 10G one, 10GBASE ACU 3M. The port is down with both: remove speed, or change the module",
        'port 10g-2: its module is a 1G one, GIGE 1000T, but it has no speed. The port is down with both: write speed: "1g", or change the module',
        "port 10g-3: speed is 1g, but its module is a 10G one, 10GBASE LR. The port is down with both: remove speed, or change the module",
        'port 10g-4: its module is a 1G one, GIGE 1000SX, but it has no speed. The port is down with both: write speed: "1g", or change the module',
    ]);
});

test("a module that fits its port gives no warning", () => {
    const device = withPorts({ "10g-1": { speed: "1g" }, "10g-2": {}, "40g-1": {} });

    expect(JunosModules.misfits(device, pic({ 0: "GIGE 1000T", 1: "10GBASE LR", 48: "40GBASE SR4" }))).toEqual([]);
});

test("an empty cage, a port the config leaves out, a QSFP port, and a management port give no warning", () => {
    const device = withPorts({ "10g-1": { speed: "1g" }, "10g-2": {}, "40g-1": {}, "1g-1": {} });

    expect(JunosModules.misfits(device, pic({ 2: "GIGE 1000T", 3: "10GBASE LR", 48: "GIGE 1000T" }))).toEqual([]);
    expect(JunosModules.misfits(device, pic({}))).toEqual([]);
});

// Juniper's copper 10G module runs at 100M, 1G, and 10G, and comes up as `ge-` on a QFX5100-48S.
test("a module whose speed its name doesn't settle gives no warning", () => {
    const device = withPorts({ "10g-1": { speed: "1g" }, "10g-2": {}, "10g-3": { speed: "1g" }, "10g-4": {} });

    expect(JunosModules.misfits(device, pic({ 0: "10GBASE T", 1: "10GBASE T", 2: "UNKNOWN", 3: "" }))).toEqual([]);
});

test("an answer that isn't the list of modules is an error, not a switch without modules", () => {
    for (const answer of ["", "error: command is not valid on this platform\n"])
        expect(() => JunosModules.misfits(aggregationSwitch, answer)).toThrow("the switch did not list its modules");
});

const folder = realpathSync(mkdtempSync(join(tmpdir(), "circuit-junos-modules-")));
const before = process.cwd();
const printed: string[] = [];
const session = spyOn(platform, "session");

/** What the switch answers to the command for its modules. */
let modules: () => Promise<string>;
let ran: string[] = [];
let closed = 0;

const FITS = pic({ 0: "10GBASE LR" });
/** In `10g-1` of the example's `core-01`, which has no speed. */
const MISFIT = pic({ 0: "GIGE 1000T" });
const MISFIT_WARNING = "core-01: port 10g-1: its module is a 1G one, GIGE 1000T, but it has no speed.";

/** Applies `core-01` of a copy of the example, since a project is read once per folder in a process. It turns LLDP on when asked. */
async function apply(name: string, lldp = false): Promise<void> {
    const copy = join(folder, name);
    cpSync(join(import.meta.dir, "..", "..", "examples", "backbone"), copy, { recursive: true });

    if (lldp) {
        const file = join(copy, "sites", "north", "core-01.ts");
        writeFileSync(file, readFileSync(file, "utf8").replace("    routing: {", "    switching: { lldp: true },\n\n    routing: {"));
    }

    process.chdir(copy);
    await (await ProjectCommands.open()).apply("core-01", true, false);
}

beforeAll(() => {
    spyOn(PathCheck, "measure").mockResolvedValue(undefined);
    spyOn(console, "log").mockImplementation((...line: unknown[]) => void printed.push(line.join(" ")));
    spyOn(console, "error").mockImplementation((...line: unknown[]) => void printed.push(line.join(" ")));
    spyOn(platform, "read").mockResolvedValue("");
    spyOn(platform, "apply").mockResolvedValue(undefined);
});

beforeEach(() => {
    printed.length = 0;
    ran = [];
    closed = 0;
    modules = async () => FITS;
    session.mockReset();
    session.mockImplementation(async () => ({
        run: (command) => {
            ran.push(command);
            return command === JunosModules.CAGES ? modules() : Promise.resolve("");
        },
        close: () => {
            closed++;
        },
    }));
});

afterAll(() => {
    mock.restore();
    process.chdir(before);
    rmSync(folder, { recursive: true, force: true });
});

test("a module that doesn't fit is a warning, and the apply goes on", async () => {
    modules = async () => MISFIT;
    await apply("misfit");

    expect(printed.join("\n")).toContain(MISFIT_WARNING);
    expect(printed.at(-1)).toBe("✔ core-01 applied.");
});

test("the neighbors and the modules are read in one login, which is then closed", async () => {
    modules = async () => MISFIT;
    await apply("one-login", true);

    expect(session).toHaveBeenCalledTimes(1);
    expect(ran).toEqual(["show lldp neighbors detail | display xml | no-more", JunosModules.CAGES]);
    expect(closed).toBe(1);
    expect(printed.join("\n")).toContain(MISFIT_WARNING);
});

test("a read of the modules that fails or can't be understood is a warning, and the apply goes on", async () => {
    const answers = {
        dropped: () => Promise.reject(new Error("read ECONNRESET")),
        refused: async () => "error: command is not valid on this platform",
    };

    for (const [name, answer] of Object.entries(answers)) {
        printed.length = 0;
        modules = answer;
        await apply(name);

        expect(printed.join("\n")).toContain("core-01: can't tell if each port fits its module: ");
        expect(printed.at(-1)).toBe("✔ core-01 applied.");
    }
    expect(closed).toBe(2);
});

test("a login that fails is a warning when it is for the modules alone, and is not tried again", async () => {
    session.mockRejectedValue(new Error("read ECONNRESET"));
    await apply("no-login");

    expect(session).toHaveBeenCalledTimes(1);
    expect(printed.join("\n")).toContain("core-01: can't tell if each port fits its module: read ECONNRESET");
    expect(printed.at(-1)).toBe("✔ core-01 applied.");
});

test("a login that fails still stops the run when the neighbors need it", async () => {
    session.mockRejectedValue(new Error("read ECONNRESET"));

    await expect(apply("no-login-lldp", true)).rejects.toThrow("read ECONNRESET");
    expect(session).toHaveBeenCalledTimes(1);
});
