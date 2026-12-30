// EOS over a real SSH shell, against fake devices that answer like a DCS-7060CX-32S running EOS 4.29.7M.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { verify } from "unixcrypt";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { FakeSshDevice } from "./fake-ssh";

const platform = Platforms.get("eos");

/** A fake switch whose prompt shows when a configuration session is open. It refuses `refused` as EOS refuses a line. */
function eos(refused?: string): FakeSshDevice {
    let inSession = false;

    return new FakeSshDevice(
        "admin",
        (command) => {
            if (command === "show version") return "Arista DCS-7060CX-32S-R\r\nSoftware image version: 4.29.7M\r\n";
            if (command === "show ip route summary") return "Operating routing protocol model: multi-agent\r\n";
            if (command === refused) return "% Invalid input\r\n";
            if (/^configure session \S+$/.test(command)) inSession = true;
            if (command.startsWith("commit timer ") || command === "abort") inSession = false;
            if (command === "write memory") return "Copy completed successfully.\r\n";
            return "";
        },
        { banner: "\r\nlab-7060>", prompt: () => (inSession ? "\r\nlab-7060(config-s-circui)#" : "\r\nlab-7060#") }
    );
}

const accepting = eos();
const refusing = eos("switchport access vlan 10");
let device: Device;
let refusingPort = 0;

/** The release the reading switch answers `show version` with. */
let release = "4.29.7M";

/** The device the reading switch holds, with words in its text that a secret's line also has. */
let reader: Device;

/** The config as the switch prints it after an apply: a header, the password as its hash, and the community in clear. */
function printed(target: Device): string {
    const header = [
        "! Command: show running-config",
        "! device: lab-7060 (DCS-7060CX-32S-R, EOS-4.29.7M)",
        "!",
        "! boot system flash:/EOS-4.29.7M.swi",
        "!",
        "no aaa root",
    ];
    // A replacer function, as a replacement string would take `$6` for a group.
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

beforeAll(async () => {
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
    delete process.env.LAB_ADMIN_PASSWORD;
    delete process.env.LAB_SNMP_COMMUNITY;
    accepting.close();
    refusing.close();
    reading.close();
});

const options = { secrets: false, rollback: 10 };

test("an apply sends the whole config into a session from the factory default, then confirms it from a fresh login", async () => {
    const plan = platform.plan(platform.render(device), "", options);
    await platform.apply(device, [device], plan, options);

    const lines = accepting.shellLines;
    const session = lines.find((line) => /^configure session circuit-\d+$/.test(line))!;
    const login = ["enable", "terminal length 0", "terminal width 32767", "show version"];

    expect(lines.slice(0, 7)).toEqual([...login, "show ip route summary", session, "rollback clean-config"]);
    // A block is left before the next one, so its lines never land in another.
    expect(lines.join("\n")).toContain(
        "ip address 198.51.100.1/31\nexit\ninterface Ethernet2/1\nswitchport access vlan 10\nexit\ninterface Ethernet3/1"
    );
    expect(lines.join("\n")).toContain("banner login\nLab switch\nEOF");
    expect(lines.slice(-7)).toEqual(["commit timer 00:10:00", ...login, `${session} commit`, "write memory"]);

    // The password crosses the wire only as its hash.
    const user = lines.find((line) => line.startsWith("username admin "))!;
    expect(user).not.toContain(FakeSshDevice.PASSWORD);
    expect(verify(FakeSshDevice.PASSWORD, /secret sha512 (\S+)$/.exec(user)![1]!)).toBe(true);
}, 60_000);

test("a refused line aborts the session, so nothing is committed", async () => {
    const target = { ...device, connection: { ...device.connection, port: refusingPort } } as Device;
    const plan = platform.plan(platform.render(target), "", options);

    await expect(platform.apply(target, [target], plan, options)).rejects.toThrow("% Invalid input");
    expect(refusing.shellLines).toContain("abort");
    expect(refusing.shellLines.some((line) => line.startsWith("commit timer"))).toBe(false);
}, 60_000);

test("a secret the CLI would change, such as one with a ?, stops the apply before it logs in", async () => {
    const withCommunity = { ...device, monitoring: { snmp: { community: { secret: "LAB_SNMP_COMMUNITY" } } } } as Device;
    const before = accepting.shellLines.length;
    const plan = platform.plan(platform.render(withCommunity), "", options);

    await expect(platform.apply(withCommunity, [withCommunity], plan, options)).rejects.toThrow("LAB_SNMP_COMMUNITY");
    expect(accepting.shellLines.length).toBe(before);
}, 60_000);

test("an enable password the switch refuses stops the login, with how to change it on EOS", async () => {
    // The switch holds the old enable password, and the config the new one.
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
            "lab-7060 refused management.privilege_password at enable. Circuit answers enable with the config's password, so it can't change it on EOS"
        );
        expect(enabling.shellLines).toEqual(["enable", "new-enable"]);
    } finally {
        delete process.env.LAB_ENABLE_PASSWORD;
        enabling.close();
    }
}, 30_000);

test("a read drops the header, hides the secrets, keeps the words around them, and plans nothing against the render", async () => {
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

test("a switch on another release is refused before its configuration is read", async () => {
    release = "4.30.1F";
    const count = reading.shellLines.length;

    await expect(platform.read(reader, [reader])).rejects.toThrow("lab-7060 runs EOS 4.30; this adapter renders for EOS 4.29");
    expect(reading.shellLines.slice(count)).toEqual(["enable", "terminal length 0", "terminal width 32767", "show version"]);

    release = "4.29.7M";
}, 30_000);

test("a space in the community of an SNMP trap stops the apply before it logs in", async () => {
    process.env.LAB_TRAP_COMMUNITY = "two words";
    const traps = [{ address: "192.0.2.97", community: { secret: "LAB_TRAP_COMMUNITY" } }];
    const target = { ...device, monitoring: { snmp: { traps } } } as Device;
    const before = accepting.shellLines.length;

    try {
        const plan = platform.plan(platform.render(target), "", options);
        await expect(platform.apply(target, [target], plan, options)).rejects.toThrow("the secret LAB_TRAP_COMMUNITY holds a character");
        expect(accepting.shellLines.length).toBe(before);
    } finally {
        delete process.env.LAB_TRAP_COMMUNITY;
    }
});

test("the error of a refused line holds no word of its secret", async () => {
    process.env.LAB_BGP_PASSWORD = "first second";
    const fake = eos("neighbor 198.51.100.0 password 0 first second");
    const neighbors = { peer: { address: "198.51.100.0", remote_as: 64511, password: { secret: "LAB_BGP_PASSWORD" } } };
    const target = {
        ...device,
        connection: { ...device.connection, port: await fake.listen() },
        routing: { bgp: { asn: 64500, router_id: "192.0.2.1", neighbors } },
    } as Device;

    try {
        const plan = platform.plan(platform.render(target), "", options);
        await expect(platform.apply(target, [target], plan, options)).rejects.toThrow(
            /^neighbor 198\.51\.100\.0 password 0 <redacted>\n {4}device said: % Invalid input$/
        );
    } finally {
        delete process.env.LAB_BGP_PASSWORD;
        fake.close();
    }
}, 60_000);
