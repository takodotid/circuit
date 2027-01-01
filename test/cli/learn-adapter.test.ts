import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Agents } from "../../src/cli/agents";
import { CliSession } from "../../src/transport/cli-session";
import { ConsoleShell, SerialConsole } from "../../src/transport/console";
import { DeviceOutputs } from "../platforms/device-outputs";
import { FakeSerialDevice } from "../platforms/fake-serial-device";
import { FakeSshDevice } from "../platforms/fake-ssh";
import { shortWaits } from "../platforms/short-waits";
import { addFiles, circuit, newFolder, programs, removeFolders } from "./terminal";
import type { Answer } from "./terminal";

const PASSWORD = FakeSshDevice.PASSWORD;
const ENABLE = "lab-enable";
const NETWORK = "export const as64500 = circuit({\n    asn: 64500,\n    sites: {},\n});\n";
const STYLE = "root = true\n[*]\nindent_style = space\nindent_size = 4\nmax_line_length = 140\n";
const MAKE = [PASSWORD, true];
const FOLDER = ".circuit/cache/learn/nxos";

const CONFIG = `version 9.3(5) Bios:version
hostname lab
username admin password 5 $5$LLJG$abcdef role network-admin
interface Ethernet1/1
  description ${PASSWORD}`;
const NXOS: Readonly<Record<string, string>> = {
    "terminal length 0": "",
    "show version": "Cisco Nexus Operating System (NX-OS) Software\n  BIOS: version 07.69\n  NXOS: version 9.3(5)",
    "show interface status": "Port          Name               Status    Vlan\nEth1/1        --                 connected trunk",
    "show running-config": CONFIG,
};

let answers = NXOS;
let prompt = "lab# ";
let restore: (() => void)[] = [];
let port = 0;
let project = "";

const device = new FakeSshDevice(
    "admin",
    (command) => {
        if (command === "enable") {
            prompt = "Password: ";
            return "";
        }
        if (prompt === "Password: ") {
            prompt = command === ENABLE ? "lab# " : "lab> ";
            return command === ENABLE ? "" : "% Access denied\r\n";
        }
        const answer = prompt === "lab> " && command === "show running-config" ? undefined : answers[command];
        return answer === undefined ? "% Invalid command at '^' marker.\r\n" : `${answer.replaceAll("\n", "\r\n")}\r\n`;
    },
    {
        get banner() {
            return prompt;
        },
        prompt: () => prompt,
    }
);

beforeAll(async () => {
    restore = [
        shortWaits(ConsoleShell, { SETTLE: 20 }),
        shortWaits(CliSession, { PROMPT_TIMEOUT_MS: 1000, LOGOUT_TIMEOUT_MS: 300 }),
        shortWaits(SerialConsole, { SILENCE_MS: 50, LOGIN_SILENCE_MS: 50 }),
    ];
    port = await device.listen();
});
beforeEach(() => {
    [answers, prompt] = [NXOS, "lab# "];
    project = newFolder({ "circuit.ts": NETWORK, ".editorconfig": STYLE });
});
afterAll(() => {
    device.close();
    restore.forEach((each) => each());
    removeFolders();
});

const learn = (given: Answer[], environment: Record<string, string> = { PATH: programs({}) }) =>
    circuit(project, ["learn", "127.0.0.1", "--user", "admin", "--port", String(port)], { answers: given, environment });
const text = (path: string) => readFileSync(join(project, path), "utf8");

test("learn makes an adapter for an OS that Circuit does not have, and the project has no errors", async () => {
    const { output, exitCode } = await learn([...MAKE, "nxos", "Cisco NX-OS 9.3", "Show the prompt"]);

    expect(exitCode).toBe(0);
    expect(output).toContain("127.0.0.1: Circuit does not know the OS of this device.");
    expect(output).toContain("Circuit made adapters/nxos/index.ts. The adapter is not complete.");
    expect(output).toContain(
        `Read ${FOLDER}/SKILL.md and follow it. Complete the Circuit adapter in adapters/nxos/index.ts for Cisco NX-OS 9.3. The saved config is ${FOLDER}/show-running-config.txt.`
    );
    expect(text("circuit.ts")).toBe(`import { nxos } from "./adapters/nxos";
export const as64500 = circuit({
    asn: 64500,
    sites: {},
    adapters: [nxos],
});
`);
    expect(text("adapters/nxos/index.ts")).toBe(String.raw`export const nxos = adapter({
    name: "nxos",
    os: "Cisco NX-OS 9.3",
    models: {},

    cli: {
        prompt: /^[\w.@:~/-]+(\([\w./-]+\))?[>#$%] ?$/m,
        start: ["terminal length 0"],
        identify: { command: "show version", answer: /^\s*NXOS: version 9\.3/m },
        refused: /^\s*(%|\^|[Ee]rror|[Ii]nvalid|[Uu]nknown)/m,
        read_only: /^show [\w .:/-]+$/,
    },
    read: "show running-config",
    secrets: [],
    plan: { known: [] },

    render: () => "",
});
`);
    expect((await circuit(project, ["validate"])).output).toContain("0 device(s), no errors.");
});

test("learn saves the output without its secrets, and the skill", async () => {
    const { output } = await learn([...MAKE, "nxos", "Cisco NX-OS 9.3", "I write it manually"]);

    expect(output).toContain("Read these files before you give them to an AI agent.");
    expect(readdirSync(join(project, FOLDER)).toSorted()).toEqual([
        "SKILL.md",
        "show-interface-status.txt",
        "show-running-config.txt",
        "show-version.txt",
    ]);
    expect(text(`${FOLDER}/SKILL.md`)).toStartWith("---\nname: circuit-adapter\n");
    expect(text(`${FOLDER}/show-running-config.txt`)).toBe(
        "version 9.3(5) Bios:version\nhostname lab\nusername admin password 5 <redacted> role <redacted>\ninterface Ethernet1/1\n  description <redacted>\n"
    );
});

test("learn starts the agent in the project, and the agent does not get the password", async () => {
    const PATH = programs({ claude: 'pwd > agent.txt; echo "$@" >> agent.txt; env >> agent.txt' });
    await learn([...MAKE, "nxos", "Cisco NX-OS 9.3", "Claude Code"], { PATH });

    const started = text("agent.txt");
    expect(started).toStartWith(`${project}\nRead ${FOLDER}/SKILL.md and follow it.`);
    expect(started).not.toContain(PASSWORD);
});

test("each agent gets the prompt in the form that it accepts", async () => {
    const PATH = programs({ codex: 'echo "$1" > codex.txt', gemini: 'echo "$1" "$2" > gemini.txt' });
    const before = process.env.PATH;
    process.env.PATH = PATH;
    const agents = Agents.installed();
    for (const agent of agents) await Agents.start(agent, "Read SKILL.md", project);
    process.env.PATH = before;

    expect(agents.map(({ name }) => name)).toEqual(["Codex", "Gemini CLI"]);
    expect([text("codex.txt"), text("gemini.txt")]).toEqual(["Read SKILL.md\n", "-i Read SKILL.md\n"]);
});

test("learn sends the password for `enable`", async () => {
    prompt = "lab> ";
    await learn([...MAKE, "nx-os", "Cisco NX-OS 9.3", ENABLE, "I write it manually"]);
    expect(text("adapters/nx-os/index.ts")).toContain('enable: { command: "enable", password: /[Pp]assword: ?$/ },');
    expect(text("adapters/nx-os/index.ts")).toStartWith("export const nxOs = adapter({");
    expect(text(".circuit/cache/learn/nx-os/show-running-config.txt")).toContain("hostname lab");
});

test("learn makes no files if the device rejects the password for `enable`", async () => {
    prompt = "lab> ";
    const { output, exitCode } = await learn([...MAKE, "nxos", "Cisco NX-OS 9.3", "wrong"]);
    expect(output).toContain("the device rejected the password for the command enable");
    expect(exitCode).toBe(1);
    expect(existsSync(join(project, "adapters"))).toBe(false);
});

test("learn tells you if the device does not show its config", async () => {
    answers = { "display version": "Lab OS software, Version 5.170", "terminal length 0": "" };
    const { output } = await learn([...MAKE, "lab", "Lab OS 5", "Show the prompt"]);
    expect(output).toContain("The device did not show its config.");
    expect(output).not.toContain("The saved config is");
    expect(text("adapters/lab/index.ts")).toContain(
        String.raw`identify: { command: "display version", answer: /^\s*Lab OS software, Version 5\.170/m }`
    );
});

test("learn makes an adapter for a version that Circuit does not have, and adds it to the list", async () => {
    answers = { ...DeviceOutputs.junos({ release: "23.4R2.13" }), "show configuration": "system {\n    host-name lab;\n}" };
    prompt = "admin@lab> ";
    writeFileSync(
        join(project, "circuit.ts"),
        'import { adapters } from "./list";\nexport const as64500 = circuit({ asn: 64500, adapters });\n'
    );
    const { output } = await learn([
        ...MAKE,
        ...["Junos", "junos", "system", "junos-23"],
        ...["", "Juniper Junos 23.4", "I write it manually"],
    ]);

    expect(output).toContain("127.0.0.1: Circuit configures only Junos 21.");
    expect(output).toContain("Use lowercase letters, numbers, and -, such as nxos.");
    expect(output).toContain("Circuit has this platform. Type a different name, such as junos-23.");
    expect(output).toContain("A device has a field with this name. Type a different name.");
    expect(output).toContain('Add this text:\nimport { junos23 } from "./adapters/junos-23";\n\nadapters: [junos23],');
    expect(text("adapters/junos-23/index.ts")).toContain('read: "show configuration"');
});

test("learn makes no files if you do not agree", async () => {
    const { output } = await learn([PASSWORD, false]);
    expect(output).toContain("Circuit made no files.");
    expect(existsSync(join(project, ".circuit/cache/learn"))).toBe(false);
});

test.skipIf(process.platform === "win32")(
    "through a serial console, the adapter gets the questions of the login",
    async () => {
        const serial = await FakeSerialDevice.start({ login: "lab login: ", prompt: "lab# ", logout: "exit", answers: NXOS }, PASSWORD);
        await circuit(project, ["learn", "--console", serial.port, "--user", "admin"], {
            answers: [...MAKE, "nxos", "Cisco NX-OS 9.3", "I write it manually"],
            environment: { PATH: `${programs({})}:${process.env.PATH}` },
        });
        serial.stop();
        expect(text("adapters/nxos/index.ts")).toContain("console: { login: /(?<!Last )(?:[Ll]ogin|[Uu]sername): ?$/,");
        expect(serial.lines.at(-1)).toBe("> exit");
    },
    30_000
);

test("the folder of an adapter that is there stays the same", async () => {
    addFiles(project, { "adapters/nxos/index.ts": "export {};\n" });
    const { output } = await learn([...MAKE, "nxos", "nexus", "Cisco NX-OS 9.3", "I write it manually"]);
    expect(output).toContain("The folder adapters/nxos is there. Type a different name.");
    expect(text("adapters/nxos/index.ts")).toBe("export {};\n");
});
