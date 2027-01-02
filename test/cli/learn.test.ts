import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RouterOsLearn } from "../../src/platforms/routeros/learn";
import { ConsoleShell, SerialConsole } from "../../src/transport/console";
import { DeviceOutputs } from "../platforms/device-outputs";
import { FakeRouterConsole } from "../platforms/fake-router-console";
import { FakeSshDevice } from "../platforms/fake-ssh";
import { shortWaits } from "../platforms/short-waits";
import { RouterOsHardware } from "../platforms/routeros-hardware";
import { circuit, newFolder, removeFolders } from "./terminal";
import type { Answer } from "./terminal";

const PASSWORD = FakeSshDevice.PASSWORD;
const NETWORK = "export const as64500 = circuit({\n    asn: 64500,\n    sites: {},\n});\n";
const ADD = "Add this model to circuit.ts?";

let answers: Record<string, string> = {};
let port = 0;
const router = new FakeSshDevice(["admin+ct300w"], (command) => answers[command] ?? "", undefined, "ROSSSH");

beforeAll(async () => {
    port = await router.listen();
});
afterAll(() => {
    router.close();
    removeFolders();
});

const learn = async (given: Answer[], text = NETWORK, args = ["127.0.0.1", "--user", "admin"]) => {
    answers = RouterOsHardware.answers("CCR2116-12G-4S+", RouterOsHardware.ccr2116());
    const folder = newFolder({ "circuit.ts": text });
    const result = await circuit(folder, ["learn", ...args, "--port", String(port)], { answers: given });
    return { ...result, file: readFileSync(join(folder, "circuit.ts"), "utf8") };
};

test("learn reads a router, shows its hardware, and adds the model to circuit.ts after a question", async () => {
    const { output, exitCode, file } = await learn([PASSWORD, true]);

    expect(output).toContain(`MikroTik RouterOS 7.24.8, CCR2116-12G-4S+
  ports           sfp: 4 (sfp-sfpplus1 to sfp-sfpplus4), rj45: 13 (ether1 to ether13)
  switch chip     98DX3255
  serial console  yes
? ${ADD}
`);
    expect(output).toContain('Circuit added the model to circuit.ts. Write `model: "CCR2116-12G-4S+"` in the file of the device.');
    expect(output).not.toContain(PASSWORD);
    expect(exitCode).toBe(0);
    expect(file).toBe(`export const as64500 = circuit({
    asn: 64500,
    sites: {},
    models: {
        routeros: {
            "CCR2116-12G-4S+": {
                ports: { sfp: 4, rj45: 13 },
                spelling: { sfp: "sfp-sfpplus{n}", rj45: "ether{n}" },
                speeds: { sfp: ["10m", "100m", "1g", "10g"], rj45: ["10m", "100m", "1g"] },
                switch_chip: "98DX3255",
            },
        },
    },
});
`);
    expect(new Set(router.commands)).toEqual(new Set(Object.keys(answers)));
});

test("without arguments, learn shows a prompt for the address and the user", async () => {
    const { output, file } = await learn(["SSH", "router", "127.0.0.1", "admin", PASSWORD, false], NETWORK, []);

    expect(output).toContain("Type an IP address, such as 192.0.2.1.");
    expect(output).toContain("Circuit made no changes.");
    expect(file).toBe(NETWORK);
});

test("in a project with two networks, learn shows a list of them", async () => {
    const { file } = await learn([PASSWORD, "as64501", true], `${NETWORK}${NETWORK.replaceAll("64500", "64501")}`);

    expect(file).toStartWith(NETWORK);
    expect(file.slice(NETWORK.length)).toContain('"CCR2116-12G-4S+"');
});

test("learn does not change a model that circuit.ts has, or models that come from a different file", async () => {
    const present = 'export const as64500 = circuit({ models: { routeros: { "CCR2116-12G-4S+": {} } } });\n';
    const known = await learn([PASSWORD], present);
    expect(known.output).toContain(
        "circuit.ts has the model CCR2116-12G-4S+ in models.routeros. To learn it again, first remove it there."
    );
    expect(known.exitCode).toBe(1);
    expect(known.file).toBe(present);

    const elsewhere = 'import { models } from "./models";\nexport const as64500 = circuit({ models });\n';
    const shown = await learn([PASSWORD], elsewhere);
    expect(shown.output).toContain("Circuit cannot change models in circuit.ts. Add this text to circuit():\n    models: {\n");
    expect(shown.file).toBe(elsewhere);
});

test("a file without the format of Circuit keeps all its other lines", async () => {
    const { file } = await learn([PASSWORD, true], "export const as64500 = circuit({\n  asn:   64500,\n});\n");

    expect(file).toStartWith("export const as64500 = circuit({\n  asn:   64500,\n    models: {\n");
});

test("learn does not add a model that Circuit has", async () => {
    answers = RouterOsHardware.answers("RB5009UG+S+", {});
    const folder = newFolder({ "circuit.ts": NETWORK });
    const { output } = await circuit(folder, ["learn", "127.0.0.1", "--user", "admin", "--port", String(port)], { answers: [PASSWORD] });

    expect(output).toContain('Circuit has this model. Write `platform: "routeros"` and `model: "RB5009UG+S+"` in the file of the device.');
    expect(readFileSync(join(folder, "circuit.ts"), "utf8")).toBe(NETWORK);
    expect(router.commands.slice(-2)).toEqual([RouterOsLearn.RESOURCE, RouterOsLearn.BOARD]);
});

test("learn stops without a terminal, and for text that is not an address", async () => {
    const folder = newFolder({ "circuit.ts": NETWORK });

    const silent = await circuit(folder, ["learn", "192.0.2.1"]);
    expect(silent.output).toContain("`circuit learn` shows prompts. Run it in a terminal.");
    expect(silent.exitCode).toBe(1);

    const name = await circuit(folder, ["learn", "edge-01"], { answers: [] });
    expect(name.output).toContain("edge-01 is not an IP address. Write an address, such as 192.0.2.1.");
});

test("learn adds the model of a switch with a different OS, and stops at a version that the adapter does not have", async () => {
    const restoreWaits = shortWaits(ConsoleShell, { SETTLE: 30 });
    let outputs = DeviceOutputs.junos({ cards: "  PIC 0   BUILTIN   BUILTIN   32x100G", ports: ["em0"] });
    outputs["show version"] = outputs["show version"]!.replace("qfx5100-48s-6q", "qfx5200-32c-32q");
    const device = new FakeSshDevice("admin", (command) => `${outputs[command] ?? "error"}\n`, {
        banner: "admin@lab> ",
        prompt: () => "admin@lab> ",
    });
    const folder = newFolder({ "circuit.ts": NETWORK });
    const run = async (given: Answer[]) =>
        circuit(folder, ["learn", "127.0.0.1", "--user", "admin", "--port", String(await listening)], { answers: given });
    const listening = device.listen();

    const added = await run([PASSWORD, true]);
    outputs = DeviceOutputs.junos({ release: "23.4R2.13" });
    const refused = await run([PASSWORD, false]);
    device.close();
    restoreWaits();

    expect(added.output).toContain(
        "Juniper Junos 21.4R3-S8.5, QFX5200-32C-32Q\n  ports           qsfp: 32 (et-0/0/0 to et-0/0/31), mgmt: 1 (em0)\n? Add"
    );
    expect(readFileSync(join(folder, "circuit.ts"), "utf8")).toContain('junos: {\n            "QFX5200-32C-32Q": {');
    expect(refused.output).toContain("Juniper Junos 23.4R2.13, QFX5100-48S-6Q\n  warn   127.0.0.1: Circuit configures only Junos 21.");
});

describe.skipIf(process.platform === "win32")("through a serial console", () => {
    let serial: FakeRouterConsole;
    let restoreWaits = () => {};

    beforeEach(async () => {
        restoreWaits = shortWaits(SerialConsole, { SILENCE_MS: 50, LOGIN_SILENCE_MS: 50 });
        serial = await FakeRouterConsole.start(RouterOsHardware.answers("CCR2116-12G-4S+", RouterOsHardware.ccr2116()), "");
    });
    afterEach(() => {
        serial.stop();
        restoreWaits();
    });

    const run = async (args: string[], given: Answer[]) => {
        const folder = newFolder({ "circuit.ts": NETWORK });
        const result = await circuit(folder, ["learn", ...args], { answers: given });
        return { ...result, file: readFileSync(join(folder, "circuit.ts"), "utf8") };
    };

    test("learn logs in to a new router, does not set a password, and adds its model", async () => {
        const { output, exitCode, file } = await run(["--console", serial.port, "--user", "admin"], ["", true]);

        expect(output).toContain(`Read the hardware of ${serial.port}, 115200 baud`);
        expect(output).toContain("sfp: 4 (sfp-sfpplus1 to sfp-sfpplus4), rj45: 13 (ether1 to ether13)");
        expect(exitCode).toBe(0);
        expect(file).toContain('"CCR2116-12G-4S+": {');

        const commands = Object.keys(RouterOsHardware.answers("", {}));
        expect(serial.lines.filter((line) => line.trim() !== ">")).toEqual(
            ["admin+cwt", "password", ...commands, "/quit"].map((line) => `> ${line}`)
        );
    }, 30_000);

    test("without arguments, learn shows the console cables of this computer, and accepts a different port", async () => {
        const ports = spyOn(SerialConsole, "usbPorts").mockReturnValue(["/dev/ttyUSB0"]);
        const { output, file } = await run(
            ["--baud", "9600"],
            ["A different console port", "ttyUSB0", serial.port, "admin", "wrong"]
        ).finally(() => ports.mockRestore());

        expect(output).toContain("  SSH (the device has an IP address)\n  /dev/ttyUSB0 (a console cable)\n  A different console port\n");
        expect(output).toContain("Type a console port, such as /dev/ttyUSB0.");
        expect(output).toContain(`${serial.port}, 9600 baud: the console rejected the login of admin`);
        expect(file).toBe(NETWORK);
    }, 30_000);

    test("learn tells you if a different program uses the port", async () => {
        const other = await SerialConsole.open({ port: serial.port, baud: 9600 }, 1);
        const { output, exitCode } = await run(["--console", serial.port, "--user", "admin"], [""]);
        await other.close();

        expect(output).toContain(`a different program uses ${serial.port}. Close that program, and then try again.`);
        expect(exitCode).toBe(1);
    });

    test("an address and a console together are an error", async () => {
        const { output } = await run(["192.0.2.1", "--console", serial.port], []);
        expect(output).toContain("An IP address is for SSH. Remove the address, or remove `--console` and `--baud`.");
    });
});
