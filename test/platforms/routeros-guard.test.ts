// What guards a RouterOS apply, over real SSH sessions against a fake device that answers as a CCR2216 on RouterOS 7.24.8 did.

import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { Platforms } from "../../src/platforms";
import type { Device } from "../../src/model";
import type { Plan } from "../../src/platforms/platform";
import { RouterOsGuard } from "../../src/platforms/routeros/guard";
import { Fixtures } from "../fixtures";
import { FakeSshDevice } from "./fake-ssh";

const platform = Platforms.get("routeros");
const options = { secrets: false, rollback: 10 };

const edge = Fixtures.device("edge-router--edge-01");

/** The protocols a switch rule takes, as the CCR2216 listed them for `RouterOsGuard`'s `:foreach` over `/console inspect`. */
const PROTOCOLS = [
    "Protocol|definition|ProtocolName | ProtocolNumber",
    "ProtocolName|definition|IpProtocol",
    "IpProtocol|definition|dccp | ddp | egp | encap | etherip | ...",
    "dccp|explanation|datagram congestion control protocol",
    "ddp|explanation|datagram delivery protocol",
    "egp|explanation|exterior gateway protocol",
    "encap|explanation|ip encapsulation",
    "etherip|explanation|ethernet within ip encapsulation",
    "ggp|explanation|gateway-gateway protocol",
    "gre|explanation|general routing encapsulation",
    "hmp|explanation|host monitoring protocol",
    "icmp|explanation|internet control message protocol",
    "icmpv6|explanation|internet control message protocol v6",
    "idpr-cmtp|explanation|idpr control message transport",
    "igmp|explanation|internet group management protocol",
    "ipencap|explanation|ip encapsulated in ip",
    "ipip|explanation|ip encapsulation",
    "ipsec-ah|explanation|IPsec AH protocol",
    "ipsec-esp|explanation|IPsec ESP protocol",
    "ipv6-encap|explanation|ipv6 encapsulation",
    "ipv6-frag|explanation|fragment header for ipv6",
    "ipv6-nonxt|explanation|no next header ipv6",
    "ipv6-opts|explanation|destination options for ipv6",
    "ipv6-route|explanation|routing header for ipv6",
    "iso-tp4|explanation|iso transport protocol class 4",
    "l2tp|explanation|layer two tunneling protcol v3",
    "ospf|explanation|open shortest path first",
    "pim|explanation|protocol independent multicast",
    "pup|explanation|parc universal packet protocol",
    "rdp|explanation|reliable datagram protocol",
    "rspf|explanation|radio shortest path first",
    "rsvp|explanation|resource reservation protocol",
    "sctp|explanation|stream control transmission protocol",
    "st|explanation|st datagram mode",
    "tcp|explanation|transmission control protocol",
    "udp|explanation|user datagram protocol",
    "udp-lite|explanation|lightweight user datagram protocol",
    "vmtp|explanation|versatile message transport",
    "vrrp|explanation|virtual router redundancy protocol",
    "xns-idp|explanation|xerox xns idp",
    "xtp|explanation|xpress transfer protocol",
    "ProtocolNumber|definition|Num",
    "Num|definition|0..255    (integer number)",
].join("\n");

/** A command that passes `:parse` and is refused once it runs, as a LAG without members is (TRAPS.md). */
const REFUSED = "/interface bonding add name=lag-probe";

/** What the device answers when asked whether it runs the restored backup, in turn. The last answer repeats. */
let restored: string[];

const fake = new FakeSshDevice("operator", (command) => {
    if (command === ":put [/system resource get version]") return "7.24.8\n";
    if (command.startsWith(":put [:parse ")) return "(evaluate)\n";
    if (command.startsWith(":foreach s in=[/console inspect as-value request=syntax path=interface,ethernet,switch,rule,add,protocol]"))
        return `${PROTOCOLS}\n`;
    if (command.startsWith(':put (([:len [/system scheduler find name="apply-rollback"]] = 0)'))
        return `${restored.length > 1 ? restored.shift()! : restored[0]!}\n`;
    if (command === REFUSED) return "failure: need at least one slave interface\n";
    return "";
});

/** A plan of one step that sends these commands. */
const planOf = (...send: string[]): Plan => ({ problems: [], steps: [{ title: "probe", show: [], send }] });

const switchRule = (protocol: string) =>
    `/interface ethernet switch rule add comment=Probe dst-address=198.51.100.0/255.255.255.0 mac-protocol=ip ports=sfp28-1 protocol=${protocol} switch=switch1`;

let device: Device;
const waitMs = RouterOsGuard.restoredWaitMs;
const pollMs = RouterOsGuard.restoredPollMs;

beforeAll(async () => {
    process.env.EDGE_01_PASSWORD = FakeSshDevice.PASSWORD;
    device = { ...edge, connection: { host: "127.0.0.1", port: await fake.listen(), user: "operator" } };
    RouterOsGuard.restoredPollMs = 10;
});

beforeEach(() => {
    fake.commands.length = 0;
    restored = ["true"];
    RouterOsGuard.restoredWaitMs = waitMs;
});

afterAll(() => {
    delete process.env.EDGE_01_PASSWORD;
    RouterOsGuard.restoredPollMs = pollMs;
    RouterOsGuard.restoredWaitMs = waitMs;
    fake.close();
});

test("a switch rule protocol the device does not list stops the apply before the backup, as :parse passes it", async () => {
    await expect(platform.apply(device, [device], planOf(switchRule("esp")), options)).rejects.toThrow(
        "probe: the device has no switch rule protocol named esp. It takes a number, dccp,"
    );
    expect(fake.commands.some((command) => command.startsWith("/system backup save"))).toBe(false);
    expect(fake.commands).not.toContain(switchRule("esp"));
});

test("a name or a number the device lists passes", async () => {
    await platform.apply(device, [device], planOf(switchRule("ipsec-esp"), switchRule("50")), options);

    expect(fake.commands).toContain(switchRule("ipsec-esp"));
    expect(fake.commands).toContain(switchRule("50"));
});

test("a refused command restores the backup, which is removed once the device has restarted with it", async () => {
    restored = ["false", "true"];

    const apply = platform.apply(device, [device], planOf("/system identity set name=edge-01", REFUSED), options);
    await expect(apply).rejects.toThrow(/apply failed, so pre-apply-\d+ was loaded: the device restarted with it, and Circuit removed it/);

    const load = fake.commands.findIndex((command) => command.startsWith("/system backup load name=pre-apply-"));
    expect(load).toBeGreaterThan(fake.commands.indexOf(REFUSED));
    expect(fake.commands.at(-1)).toBe('/file remove [find name~"^pre-apply-[0-9]+.backup"]');
});

test("a restore the device never shows leaves the backup for the rollback, and says how it goes", async () => {
    restored = ["false"];
    RouterOsGuard.restoredWaitMs = 50;

    await expect(platform.apply(device, [device], planOf(REFUSED), options)).rejects.toThrow("the next apply removes it");
    expect(fake.commands).not.toContain('/file remove [find name~"^pre-apply-[0-9]+.backup"]');
});
