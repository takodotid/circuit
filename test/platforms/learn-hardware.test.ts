import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { MODELS } from "../../src/config/models";
import { Platforms } from "../../src/platforms";
import { DeviceHardware } from "../../src/platforms/device-hardware";
import { CliSession } from "../../src/transport/cli-session";
import { ConsoleShell, SerialConsole } from "../../src/transport/console";
import { Ssh } from "../../src/transport/ssh";
import { DeviceOutputs } from "./device-outputs";
import { FakeSerialDevice } from "./fake-serial-device";
import { FakeSshDevice } from "./fake-ssh";
import { shortWaits } from "./short-waits";

const MANUAL = "Write the model manually, as https://circuit.tako.id/guide/project#a-new-model shows.";

type Answers = Readonly<Record<string, string>>;

const sent: string[] = [];

const read = async (platform: string, answers: Answers) => {
    sent.length = 0;
    const { command, read: learn } = Platforms.get(platform).hardware!;
    const session = {
        run: async (line: string) => {
            sent.push(line);
            return answers[line]!;
        },
        close: () => {},
    };
    return learn(session, answers[command]!);
};

const known = (platform: keyof typeof MODELS, model: string) => {
    const { ports, spelling } = (MODELS[platform] as Record<string, { ports?: object; spelling: object }>)[model]!;
    return { ports, spelling };
};

describe("a model that Circuit has gives the same ports from the output of the device", () => {
    test.each([
        ["vrp", "CE6855-48S6Q-HI", "Huawei VRP V200R005C00SPC800", DeviceOutputs.vrp()],
        ["raisecom-ros", "RAX721-C-6C48", "Raisecom ROS 6.5.2", DeviceOutputs.raisecom()],
        ["junos", "QFX5100-48S-6Q", "Juniper Junos 21.4R3-S8.5", DeviceOutputs.junos()],
        ["eos", "DCS-7060CX-32S", "Arista EOS 4.29.7M", DeviceOutputs.eos()],
    ] as const)("%s", async (platform, model, os, answers) => {
        expect(await read(platform, answers)).toEqual({ os, model, spec: known(platform, model) as never });
    });

    test("FortiOS, which does not show the speed of the management ports", async () => {
        const { ports, spelling } = MODELS.fortios["FG-3700D"];
        expect(await read("fortios", DeviceOutputs.fortios())).toEqual({
            os: "Fortinet FortiOS 6.2.2",
            model: "FG-3700D",
            spec: {
                ports: { "40g": ports["40g"], "10g": ports["10g"], mgmt: 2 },
                spelling: { "40g": spelling["40g"], "10g": spelling["10g"], mgmt: "mgmt{n}" },
            },
        });
        expect(sent).toEqual(["config global", "get system interface physical", "diagnose npu np6 port-list", "end"]);
    });
});

describe("the ports that a device shows", () => {
    test("a firewall without VDOMs, with a port that has no number", async () => {
        const answers = DeviceOutputs.fortios({ vdoms: "disable", ports: ["dmz", "port5", "port6"] });
        const { spec } = await read("fortios", answers);
        expect(spec).toEqual({ ports: { "10g": 2, dmz: 1 }, spelling: { "10g": "port{n+4}", dmz: "dmz" } });
        expect(sent).toEqual(["get system interface physical", "diagnose npu np6 port-list"]);
    });

    test("a switch with copper ports", async () => {
        const ports = [
            ...[1, 2].map((n) => DeviceOutputs.eosPort(`Et${n}`, "a-100M", "10/100/1000")),
            ...[3, 4].map((n) => DeviceOutputs.eosPort(`Et${n}`, "10G")),
            DeviceOutputs.eosPort("Ma1", "a-1G", "10/100/1000"),
        ];
        expect((await read("eos", DeviceOutputs.eos("4.29.7M", ports))).spec).toEqual({
            ports: { "10g": 2, "1g": 2, management: 1 },
            spelling: { "10g": "Ethernet{n+2}", "1g": "Ethernet{n}", management: "Management{n}" },
        });
    });

    test("a port that is divided into four ports is one port", async () => {
        const ports = [1, 2, 3, 4].map((lane) => DeviceOutputs.eosPort(`Et1/${lane}`, "100G"));
        expect((await read("eos", DeviceOutputs.eos("4.29.7M", ports))).spec).toEqual({
            ports: { "100g": 1 },
            spelling: { "100g": "Ethernet{n}/1" },
        });
    });
});

describe("Circuit stops when the device does not show a clear answer", () => {
    const filled = [DeviceOutputs.eosPort("Et1/1", "40G", "40GBASE-CR4")];
    const between = [
        DeviceOutputs.eosPort("Et1", "25G"),
        DeviceOutputs.eosPort("Et2", "10G", "10GBASE-SR"),
        DeviceOutputs.eosPort("Et3", "10G"),
    ];
    const faster = [DeviceOutputs.eosPort("Et1", "10G"), DeviceOutputs.eosPort("Et2", "25G", "25GBASE-CR")];
    const copper = [DeviceOutputs.eosPort("Et1", "10G"), DeviceOutputs.eosPort("Et2", "a-1G", "1000BASE-T")];
    const transceiver = (port: string) =>
        `The switch did not show the maximum speed of Ethernet${port}, because the port can have a transceiver. ${MANUAL}`;
    const PORT = "40GE1/0/1";
    const pic = (text: string) => ({ cards: `  PIC 0                   BUILTIN      BUILTIN           ${text}` });

    test.each<[problem: string, platform: string, answers: Answers, message: string]>([
        ["ports with only transceivers", "eos", DeviceOutputs.eos("4.29.7M", filled), transceiver("1/1")],
        ["a port that is copper, or has a copper transceiver", "eos", DeviceOutputs.eos("4.29.7M", copper), transceiver("2")],
        ["a transceiver between two speeds", "eos", DeviceOutputs.eos("4.29.7M", between), transceiver("2")],
        ["a transceiver that is faster than the empty ports", "eos", DeviceOutputs.eos("4.29.7M", faster), transceiver("2")],
        ["no ports", "vrp", DeviceOutputs.vrp(undefined, []), `The device showed no Ethernet ports. ${MANUAL}`],
        [
            "a part of a port",
            "vrp",
            DeviceOutputs.vrp(undefined, [`${PORT}:1`]),
            `The port ${PORT}:1 is a part of a different port. ${MANUAL}`,
        ],
        [
            "a stack",
            "vrp",
            DeviceOutputs.vrp(undefined, ["10GE1/0/1", "10GE2/0/1", "10GE3/0/1"]),
            `Circuit cannot give a name to the class of the port 10GE2/0/1. ${MANUAL}`,
        ],
        [
            "a port type without a known name",
            "raisecom-ros",
            DeviceOutputs.raisecom(["GE1/1/1"]),
            `Circuit does not know the name of the port GE1/1/1 in the config. ${MANUAL}`,
        ],
        [
            "a PIC with a different text",
            "junos",
            DeviceOutputs.junos(pic("10/100/1000BASE-T")),
            `Circuit cannot read the ports of PIC 0 from the text 10/100/1000BASE-T. ${MANUAL}`,
        ],
        [
            "a port that the PIC does not have",
            "junos",
            DeviceOutputs.junos({ ports: ["et-0/0/2"] }),
            `The port et-0/0/2 of the switch does not agree with the ports of its PIC. ${MANUAL}`,
        ],
        [
            "two switches in a Virtual Chassis",
            "junos",
            DeviceOutputs.junos({ cards: "  PIC 0  BUILTIN  BUILTIN  48x10G-6x40G\nFPC 1            REV 23   650-049938" }),
            `Circuit reads only a switch with one FPC, which is not in a Virtual Chassis. ${MANUAL}`,
        ],
        [
            "a firewall without NP6 chips",
            "fortios",
            DeviceOutputs.fortios({ speeds: "command parse error before 'np6'\nCommand fail. Return code -61" }),
            `The firewall did not show the speeds of its ports. Circuit reads them only from NP6 chips. ${MANUAL}`,
        ],
    ])("%s", async (_, platform, answers, message) => {
        await expect(read(platform, answers)).rejects.toThrow(message);
    });

    test.each<[platform: string, answers: Answers, unsupported: string]>([
        ["vrp", DeviceOutputs.vrp("S5735-L24T4X-A1"), "Circuit configures only CloudEngine switches (CE)."],
        ["junos", DeviceOutputs.junos({ release: "23.4R2.13" }), "Circuit configures only Junos 21."],
        ["fortios", DeviceOutputs.fortios({ release: "7.4.5" }), "Circuit configures only FortiOS 6.2."],
        ["eos", DeviceOutputs.eos("4.32.1F"), "Circuit configures only EOS 4.29."],
    ])("a version of %s that the adapter does not have", async (platform, answers, unsupported) => {
        const learned = await read(platform, answers);
        expect(learned.unsupported).toBe(unsupported);
        expect(learned.spec).toBeUndefined();
    });
});

test("Circuit identifies each command that reads the hardware as a read, or as a setting of the session", async () => {
    const outputs = {
        vrp: DeviceOutputs.vrp(),
        "raisecom-ros": DeviceOutputs.raisecom(),
        junos: DeviceOutputs.junos(),
        fortios: DeviceOutputs.fortios(),
        eos: DeviceOutputs.eos(),
    };
    const other = Object.entries(outputs).flatMap(([platform, answers]) =>
        Object.keys(answers).filter((command) => !Platforms.get(platform).readOnly(command))
    );
    expect(other).toEqual(["screen-length 0 temporary", "terminal page-break disable", "config global", "end", "terminal length 0"]);
});

describe("through SSH, Circuit finds the OS", () => {
    let answers: Answers = {};
    let prompt = "";
    let banner = "";
    const device = new FakeSshDevice(
        "admin",
        (command) => (answers[command] === undefined ? "% Unknown command.\r\n" : `${answers[command].replaceAll("\n", "\r\n")}\r\n`),
        {
            get banner() {
                return banner + prompt;
            },
            prompt: () => prompt,
        }
    );
    let login = { host: "127.0.0.1", port: 0, user: "admin", password: FakeSshDevice.PASSWORD };
    let restore = () => {};

    beforeAll(async () => {
        restore = shortWaits(ConsoleShell, { SETTLE: 30 });
        login = { ...login, port: await device.listen() };
    });
    afterAll(() => {
        restore();
        device.close();
    });

    test.each([
        ["vrp", "<lab>", "\r\nWarning: The password is old. Change now? [Y/N]:", DeviceOutputs.vrp()],
        ["raisecom-ros", "lab# ", "", DeviceOutputs.raisecom()],
        ["junos", "admin@lab> ", "--- JUNOS 21.4R3\r\n", DeviceOutputs.junos()],
        ["junos", "root@lab:RE:0% ", "", { ...DeviceOutputs.junos(), "exec cli": "" }],
        ["fortios", "lab # ", "No change of the config.\r\n(Press 'a' to accept):", DeviceOutputs.fortios()],
        ["eos", "lab>", "", DeviceOutputs.eos()],
    ])("%s, with the prompt %s", async (platform, shown, question, outputs) => {
        [answers, prompt, banner] = [outputs, shown, question];
        const found = await DeviceHardware.read(login);
        expect(found.platform).toBe(platform);
        expect(found.spec).toBeDefined();
    });

    test("a server with an incorrect signature, on the second try", async () => {
        [answers, prompt, banner] = [DeviceOutputs.vrp(), "<lab>", ""];
        const open = Ssh.connect.bind(Ssh);
        const connect = spyOn(Ssh, "connect").mockImplementation((given) =>
            given.hostKeys ? open(given) : Ssh.retrying(() => Promise.reject(new Error("Handshake failed: signature verification failed")))
        );
        const { platform } = await DeviceHardware.read(login);
        const hostKeys = connect.mock.calls.map(([given]) => given.hostKeys);
        connect.mockRestore();

        expect(platform).toBe("vrp");
        expect(hostKeys).toEqual([undefined, ["ssh-rsa"]]);
    });

    test("a device with a different OS stops the command", async () => {
        [answers, prompt, banner] = [{}, "lab# ", ""];
        await expect(DeviceHardware.read(login)).rejects.toThrow("Circuit does not know the OS of this device.");
    });

    test.each([
        ["lab: ", "the console did not reply: lab: "],
        ["Change now? [Y/N]:", "the device continued to show questions after the login"],
    ])("a device that shows only %s stops the command", async (shown, problem) => {
        [answers, prompt, banner] = [{}, shown, ""];
        const long = shortWaits(CliSession, { PROMPT_TIMEOUT_MS: 300 });
        await expect(DeviceHardware.read(login)).rejects.toThrow(problem);
        long();
    });

    test("a server without an SSH name is not RouterOS", async () => {
        const closed = { ...login, port: 1 };
        const connect = spyOn(Ssh, "connect").mockRejectedValue(new Error("connect ECONNREFUSED"));
        await expect(DeviceHardware.read(closed)).rejects.toThrow("connect ECONNREFUSED");
        connect.mockRestore();
    });
});

describe.skipIf(process.platform === "win32")("through a serial console, Circuit finds the OS, and logs out", () => {
    let restore: (() => void)[] = [];
    beforeAll(() => {
        restore = [
            shortWaits(ConsoleShell, { SETTLE: 30 }),
            shortWaits(SerialConsole, { SILENCE_MS: 50, LOGIN_SILENCE_MS: 50 }),
            shortWaits(DeviceHardware, { SILENCE_MS: 200 }),
        ];
    });
    afterAll(() => restore.forEach((each) => each()));

    test.each([
        ["vrp", "Username:", "<lab>", "quit", DeviceOutputs.vrp()],
        ["eos", "lab login: ", "lab>", "exit", DeviceOutputs.eos()],
    ])(
        "%s",
        async (platform, login, prompt, logout, answers) => {
            const device = await FakeSerialDevice.start({ login, prompt, logout, answers }, "lab-pass");
            const found = await DeviceHardware.read({ console: { port: device.port, baud: 9600 }, user: "admin", password: "lab-pass" });
            await Bun.sleep(300);
            device.stop();

            expect(found.platform).toBe(platform);
            expect(found.spec).toBeDefined();
            expect(device.lines.at(-1)).toBe(`> ${logout}`);
        },
        30_000
    );

    test("an incorrect password stops the command, and closes the port", async () => {
        const cli = { login: "lab login: ", prompt: "lab>", logout: "exit", answers: {} };
        const device = await FakeSerialDevice.start(cli, "lab-pass");
        const login = { console: { port: device.port, baud: 9600 }, user: "admin", password: "other" };
        await expect(DeviceHardware.read(login)).rejects.toThrow("the console rejected the login of admin");
        device.stop();
    });
});
