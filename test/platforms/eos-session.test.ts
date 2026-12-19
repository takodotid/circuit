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
});

afterAll(() => {
    delete process.env.LAB_ADMIN_PASSWORD;
    delete process.env.LAB_SNMP_COMMUNITY;
    accepting.close();
    refusing.close();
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
