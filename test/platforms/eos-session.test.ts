import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { verify } from "unixcrypt";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { Eos } from "../../src/platforms/eos";
import { ConsoleShell } from "../../src/transport/console";
import { Ssh } from "../../src/transport/ssh";
import { FakeConsole } from "./fake-console";
import { FakeSshDevice } from "./fake-ssh";

const platform = Platforms.get("eos");

function eos(refused?: string, answers: Readonly<Record<string, string>> = {}): FakeSshDevice {
    let inSession = false;

    return new FakeSshDevice(
        "admin",
        (command) => {
            if (command === "show version") return "Arista DCS-7060CX-32S-R\r\nSoftware image version: 4.29.7M\r\n";
            if (command === "show ip route summary") return `Operating routing protocol model: ${answers[command] ?? "multi-agent"}\r\n`;
            if (command === refused) return "% Invalid input\r\n";
            if (/^configure session \S+$/.test(command)) inSession = true;
            if (command.startsWith("commit timer ") || command === "abort") inSession = false;
            return answers[command] ?? (command === "write memory" ? "Copy completed successfully.\r\n" : "");
        },
        { banner: "\r\nlab-7060>", prompt: () => (inSession ? "\r\nlab-7060(config-s-circui)#" : "\r\nlab-7060#") }
    );
}

const accepting = eos();
const refusing = eos("switchport access vlan 10");
let device: Device;
let refusingPort = 0;

let release = "4.29.7M";

let reader: Device;

function printed(target: Device): string {
    const header = [
        "! Command: show running-config",
        "! device: lab-7060 (DCS-7060CX-32S-R, EOS-4.29.7M)",
        "!",
        "! boot system flash:/EOS-4.29.7M.swi",
        "!",
        "no aaa root",
    ];
    const body = platform
        .render(target)
        .trim()
        .split("\n")
        .map((line) => line.replace(/secret sha512 \S+/, () => "secret sha512 $6$Lab$Hash").replace(/<secret:\w+>/, "lab-community"));
    return `${[...header, ...body, "end"].join("\r\n")}\r\n`;
}

const reading = new FakeSshDevice(
    "admin",
    (command) => {
        if (command === "show version") return `Arista DCS-7060CX-32S-R\r\nSoftware image version: ${release}\r\n`;
        if (command === "show running-config") return printed(reader);
        return "";
    },
    { banner: "\r\nlab-7060>", prompt: () => "\r\nlab-7060#" }
);

const SHORT_WAIT_MS = 50;
const WAITS = [
    [ConsoleShell, "SETTLE"],
    [Eos, "BANNER_QUIET_MS"],
    [Ssh, "BANNER_SETTLE_MS"],
] as const;
const usualWaits = WAITS.map(([owner, name]) => [owner, name, Reflect.get(owner, name)] as const);

beforeAll(async () => {
    for (const [owner, name] of WAITS) Reflect.set(owner, name, SHORT_WAIT_MS);
    process.env.LAB_ADMIN_PASSWORD = FakeSshDevice.PASSWORD;
    process.env.LAB_SNMP_COMMUNITY = "community?";
    device = {
        name: "lab-7060",
        site: "lab",
        platform: "eos",
        model: "DCS-7060CX-32S",
        connection: { host: "127.0.0.1", port: await accepting.listen(), user: "admin" },
        system: { banner: "Lab switch", users: { admin: { role: "admin", password: { secret: "LAB_ADMIN_PASSWORD" } } } },
        management: { ssh: {} },
        switching: { vlans: { servers: { id: 10 } }, lldp: true },
        interfaces: {
            ethernet: {
                "100g-1": { description: "uplink", addresses: ["198.51.100.1/31"] },
                "100g-2": { access_vlan: "servers" },
            },
        },
    } as Device;
    refusingPort = await refusing.listen();
    reader = {
        ...device,
        connection: { ...device.connection, port: await reading.listen() },
        system: { ...device.system, banner: "Lab switch\nYour password and activity are logged" },
        monitoring: { snmp: { community: { secret: "LAB_SNMP_COMMUNITY" }, location: "Rack 4, key room" } },
    } as Device;
});

afterAll(() => {
    for (const [owner, name, wait] of usualWaits) Reflect.set(owner, name, wait);
    delete process.env.LAB_ADMIN_PASSWORD;
    delete process.env.LAB_SNMP_COMMUNITY;
    accepting.close();
    refusing.close();
    reading.close();
});

const options = { secrets: false, rollback: 10 };

test("an apply sends the full config to a session from the factory default, then makes it permanent from a new login", async () => {
    const plan = platform.plan(platform.render(device), "", options);
    await platform.apply(device, [device], plan, options);

    const lines = accepting.shellLines;
    const session = lines.find((line) => /^configure session circuit-\d+$/.test(line))!;
    const login = ["enable", "terminal length 0", "terminal width 32767", "show version"];

    expect(lines.slice(0, 7)).toEqual([...login, "show ip route summary", session, "rollback clean-config"]);
    expect(lines.join("\n")).toContain(
        "ip address 198.51.100.1/31\nexit\ninterface Ethernet2/1\nswitchport access vlan 10\nexit\ninterface Ethernet3/1"
    );
    expect(lines.join("\n")).toContain("banner login\nLab switch\nEOF");
    expect(lines.slice(-7)).toEqual(["commit timer 00:10:00", ...login, `${session} commit`, "write memory"]);

    const user = lines.find((line) => line.startsWith("username admin "))!;
    expect(user).not.toContain(FakeSshDevice.PASSWORD);
    expect(verify(FakeSshDevice.PASSWORD, /secret sha512 (\S+)$/.exec(user)![1]!)).toBe(true);
}, 60_000);

test("a rejected line aborts the session, thus there is no commit", async () => {
    const target = { ...device, connection: { ...device.connection, port: refusingPort } } as Device;
    const plan = platform.plan(platform.render(target), "", options);

    await expect(platform.apply(target, [target], plan, options)).rejects.toThrow("The device replied: % Invalid input");
    expect(refusing.shellLines).toContain("abort");
    expect(refusing.shellLines.some((line) => line.startsWith("commit timer"))).toBe(false);
}, 60_000);

test("a secret that the CLI can change, such as one with a ?, stops the apply before the login", async () => {
    const withCommunity = { ...device, monitoring: { snmp: { community: { secret: "LAB_SNMP_COMMUNITY" } } } } as Device;
    const before = accepting.shellLines.length;
    const plan = platform.plan(platform.render(withCommunity), "", options);

    await expect(platform.apply(withCommunity, [withCommunity], plan, options)).rejects.toThrow("LAB_SNMP_COMMUNITY");
    expect(accepting.shellLines.length).toBe(before);
}, 60_000);

test("an enable password that the switch rejects stops the login, and the error tells how to change it on EOS", async () => {
    let asked = false;
    let privileged = false;
    const enabling = new FakeSshDevice(
        "admin",
        (command) => {
            if (command === "enable") {
                asked = true;
                return "";
            }
            if (asked) {
                asked = false;
                privileged = command === "old-enable";
                return privileged ? "" : "% Access denied\r\n";
            }
            return "";
        },
        { banner: "\r\nlab-7060>", prompt: () => (asked ? "Password: " : privileged ? "\r\nlab-7060#" : "\r\nlab-7060>") }
    );
    process.env.LAB_ENABLE_PASSWORD = "new-enable";
    const target = {
        ...device,
        connection: { ...device.connection, port: await enabling.listen() },
        management: { ...device.management, privilege_password: { secret: "LAB_ENABLE_PASSWORD" } },
    } as Device;

    try {
        await expect(platform.read(target, [target])).rejects.toThrow(
            "lab-7060 rejected management.privilege_password at enable. Circuit answers enable with the password in the config, thus it cannot change the password on EOS"
        );
        expect(enabling.shellLines).toEqual(["enable", "new-enable"]);
    } finally {
        delete process.env.LAB_ENABLE_PASSWORD;
        enabling.close();
    }
}, 30_000);

test("a read removes the header and the secrets, and the render then plans no change", async () => {
    const current = await platform.read(reader, [reader]);

    expect(reading.shellLines).toEqual(["enable", "terminal length 0", "terminal width 32767", "show version", "show running-config"]);
    expect(current).not.toContain("! Command");
    expect(current).not.toContain("EOS-4.29.7M.swi");
    expect(current).not.toContain("$6$Lab$Hash");
    expect(current).not.toContain("lab-community");
    expect(current).toContain("\nYour password and activity are logged\n");
    expect(current).toContain("\nsnmp-server location Rack 4, key room\n");
    expect(platform.plan(platform.render(reader), current, options).steps).toEqual([]);
}, 30_000);

test("Circuit rejects a switch with a different release before it reads the configuration", async () => {
    release = "4.30.1F";
    const count = reading.shellLines.length;

    await expect(platform.read(reader, [reader])).rejects.toThrow("lab-7060 runs EOS 4.30, but this adapter renders for EOS 4.29.");
    expect(reading.shellLines.slice(count)).toEqual(["enable", "terminal length 0", "terminal width 32767", "show version"]);

    release = "4.29.7M";
}, 30_000);

const applyTo = async (answers: Readonly<Record<string, string>>) => {
    const fake = eos(undefined, answers);
    const target = { ...device, connection: { ...device.connection, port: await fake.listen() } } as Device;
    const plan = platform.plan(platform.render(target), "", options);
    const failure = await platform.apply(target, [target], plan, options).then(
        () => undefined,
        (error: unknown) => String(error)
    );
    fake.close();
    return { error: failure, lines: fake.shellLines };
};

test("a switch with a different routing model stops the apply before the session, and the error tells how to change it", async () => {
    const { error, lines } = await applyTo({ "show ip route summary": "ribd" });

    expect(error).toContain("lab-7060 runs the ribd routing model, but Circuit needs multi-agent. Configure");
    expect(lines.some((line) => line.startsWith("configure"))).toBe(false);
}, 60_000);

test("an answer that starts with ! is a warning, thus the apply continues", async () => {
    const { error, lines } = await applyTo({ "description uplink": "! Transceiver for interface Et1/1 is not present\r\n" });

    expect(error).toBeUndefined();
    expect(lines.at(-1)).toBe("write memory");
}, 60_000);

test("a write that does not complete gives an error with the answer of the switch", async () => {
    const { error } = await applyTo({ "write memory": "No space left on device\r\n" });

    expect(error).toContain("The commit is permanent, but the switch did not write it to `startup-config`: No space left on device");
}, 60_000);

const ONE_WORD_SECRETS: Readonly<Record<string, Partial<Device>>> = {
    "an SNMP community": { monitoring: { snmp: { community: { secret: "LAB_SPACED_SECRET" } } } },
    "the community of an SNMP trap": {
        monitoring: { snmp: { traps: [{ address: "192.0.2.97", community: { secret: "LAB_SPACED_SECRET" } }] } },
    },
    "the key of a TACACS+ server": {
        system: { aaa: { tacacs: [{ address: "192.0.2.98", secret_key: { secret: "LAB_SPACED_SECRET" } }], remote_role: "operator" } },
    },
    "the key of a RADIUS server": {
        system: { aaa: { radius: [{ address: "192.0.2.98", secret_key: { secret: "LAB_SPACED_SECRET" } }], remote_role: "operator" } },
    },
    "the licensee for unsupported transceivers": {
        system: { unsupported_transceivers: { licensee: { secret: "LAB_SPACED_SECRET" }, key: { secret: "LAB_ADMIN_PASSWORD" } } },
    },
    "the key for unsupported transceivers": {
        system: { unsupported_transceivers: { licensee: { secret: "LAB_ADMIN_PASSWORD" }, key: { secret: "LAB_SPACED_SECRET" } } },
    },
};

for (const [name, settings] of Object.entries(ONE_WORD_SECRETS)) {
    test(`a secret with a space stops the apply in ${name}, which EOS reads as one word`, async () => {
        process.env.LAB_SPACED_SECRET = "two words";
        const target = { ...device, ...settings, system: { ...device.system, ...settings.system } } as Device;
        const before = accepting.shellLines.length;
        const plan = platform.plan(platform.render(target), "", options);

        try {
            await expect(platform.apply(target, [target], plan, options)).rejects.toThrow(
                "The secret LAB_SPACED_SECRET contains a character that the EOS CLI cannot accept there. Such a character is a ?, or a line break. In an SNMP community, a server key, or a transceiver license, it is also a space."
            );
            expect(accepting.shellLines.length).toBe(before);
        } finally {
            delete process.env.LAB_SPACED_SECRET;
        }
    });
}

test("the error of a rejected line contains no word of its secret", async () => {
    process.env.LAB_BGP_PASSWORD = "first second";
    const fake = eos("neighbor 198.51.100.0 password 0 first second");
    const target = {
        ...device,
        connection: { ...device.connection, port: await fake.listen() },
        routing: {
            bgp: {
                asn: 64500,
                router_id: "192.0.2.1",
                neighbors: { peer: { address: "198.51.100.0", remote_as: 64511, password: { secret: "LAB_BGP_PASSWORD" } } },
            },
        },
    } as Device;
    const plan = platform.plan(platform.render(target), "", options);

    try {
        await expect(platform.apply(target, [target], plan, options)).rejects.toThrow(
            /^neighbor 198\.51\.100\.0 password 0 <redacted>\n {4}The device replied: % Invalid input$/
        );
    } finally {
        delete process.env.LAB_BGP_PASSWORD;
        fake.close();
    }
}, 60_000);

test("if no new login succeeds after the commit, the error tells that EOS restores the previous configuration", async () => {
    const pause = Ssh.loginPauseMs;
    Ssh.loginPauseMs = 10;
    const fake: FakeSshDevice = eos(undefined, {
        get "commit timer 00:10:00"() {
            fake.close();
            return "";
        },
    });
    const target = { ...device, connection: { ...device.connection, port: await fake.listen() } } as Device;

    try {
        await expect(platform.apply(target, [target], platform.plan(platform.render(target), "", options), options)).rejects.toThrow(
            /^The switch committed for 10 minute\(s\), but a new login failed\. EOS then restores the previous configuration: .*ECONNREFUSED.* on all 4 tries$/
        );
        expect(fake.shellLines.at(-1)).toBe("commit timer 00:10:00");
    } finally {
        Ssh.loginPauseMs = pause;
    }
}, 60_000);

test("a plan without changes does not log in", async () => {
    const before = accepting.shellLines.length;
    const rendered = platform.render(device);

    await platform.apply(device, [device], { steps: [], problems: [] }, options);
    await platform.apply(device, [device], platform.plan(rendered, rendered, options), options);

    expect(accepting.shellLines.length).toBe(before);
});

test("a read that stops before the end of the configuration is an error", async () => {
    const fake = eos(undefined, { "show running-config": "hostname lab-7060\r\ninterface Ethernet1/1\r\n" });
    const target = { ...device, connection: { ...device.connection, port: await fake.listen() } } as Device;

    await expect(platform.read(target, [target])).rejects.toThrow("lab-7060 did not give the full configuration.");
    fake.close();
}, 30_000);

test("Circuit rejects a device that does not show an EOS release", async () => {
    release = "";
    await expect(platform.read(reader, [reader])).rejects.toThrow("lab-7060 did not answer as EOS.");
    release = "4.29.7M";
}, 30_000);

test("Circuit rejects a device that shows no EOS prompt after the login", async () => {
    const reads = spyOn(Ssh, "readUntil").mockResolvedValue("Welcome to the lab server\r\n$ ");
    const before = accepting.shellLines.length;

    try {
        await expect(platform.read(device, [device])).rejects.toThrow("lab-7060 did not answer as EOS.");
        expect(accepting.shellLines.length).toBe(before);
    } finally {
        reads.mockRestore();
    }
});

test("a switch that needs an enable password gives an error if the config has none", async () => {
    let asked = false;
    const fake = new FakeSshDevice(
        "admin",
        (command) => {
            asked = command === "enable";
            return "";
        },
        { banner: "\r\nlab-7060>", prompt: () => (asked ? "Password: " : "\r\nlab-7060>") }
    );
    const target = { ...device, connection: { ...device.connection, port: await fake.listen() } } as Device;

    await expect(platform.read(target, [target])).rejects.toThrow(
        "lab-7060 needs an enable password. Write management.privilege_password."
    );
    fake.close();
});

test("the output of a command shows no hash, key, or community of the switch", () => {
    const shown = platform.scrubOutput!(
        [
            "username admin privilege 15 role network-admin secret sha512 $6$Lab$Hash",
            "username admin ssh-key ssh-ed25519 AAAAC3Nz admin@example",
            "snmp-server community lab-community ro",
            "snmp-server user netops circuit v3 auth sha AuthPass priv aes PrivPass",
            "radius-server host 192.0.2.98 key 7 0A1B2C",
            "   neighbor 198.51.100.0 password 7 3D4E5F",
        ].join("\n")
    );

    expect(shown.split("\n")).toEqual([
        "username admin privilege 15 role network-admin secret sha512 <redacted>",
        "username admin ssh-key ssh-ed25519 AAAAC3Nz admin@example",
        "snmp-server community <redacted> ro",
        "snmp-server user netops circuit v3 auth sha <redacted> priv aes <redacted>",
        "radius-server host 192.0.2.98 key 7 <redacted>",
        "   neighbor 198.51.100.0 password 7 <redacted>",
    ]);
});

const CONSOLE_ANSWERS: Readonly<Record<string, string>> = {
    "show version": "Software image version: 4.29.7M\r\n",
    "show ip route summary": "Operating routing protocol model: multi-agent\r\n",
    "write memory": "Copy completed successfully.\r\n",
};
const consoleSwitch = new FakeConsole(
    (command) => CONSOLE_ANSWERS[command] ?? "",
    () => "\r\nlab-7060#"
);

const onConsole = () => ({ ...device, connection: { user: "admin", console: FakeConsole.PORT } }) as Device;

test("an apply on the console logs in again on the same line before the last commit, and then logs out", async () => {
    const target = onConsole();
    consoleSwitch.connect();

    try {
        await platform.apply(target, [target], platform.plan(platform.render(target), "", options), { ...options, console: true });
    } finally {
        consoleSwitch.disconnect();
    }

    const session = consoleSwitch.commands.find((line) => /^configure session circuit-\d+$/.test(line))!;
    expect(consoleSwitch.commands.slice(-7)).toEqual([
        "commit timer 00:10:00",
        "enable",
        "terminal length 0",
        "terminal width 32767",
        `${session} commit`,
        "write memory",
        "exit",
    ]);
    expect([consoleSwitch.opened, consoleSwitch.closed]).toEqual([1, 1]);
}, 60_000);

test("a rejected login on the console closes the line, and Circuit sends no command", async () => {
    const target = onConsole();
    consoleSwitch.reset();
    consoleSwitch.logins = ["rejected"];
    consoleSwitch.connect();

    try {
        await expect(platform.read(target, [target], { console: true })).rejects.toThrow("the console rejected the login of admin");
        expect(consoleSwitch.commands).toEqual([]);
        expect(consoleSwitch.closed).toBe(1);
    } finally {
        consoleSwitch.disconnect();
    }
});
