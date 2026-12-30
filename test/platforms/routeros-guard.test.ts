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

const UNKNOWN = "/interface lagg add name=lag-probe";
const REFUSED = "/interface bonding add name=lag-probe";

let restored: string[];

const fake = new FakeSshDevice("operator", (command) => {
    if (command === ":put [/system resource get version]") return "7.24.8\n";
    if (command === `:put [:parse "${UNKNOWN}"]`) return "syntax error (line 1 column 12)\n";
    if (command.startsWith(":put [:parse ")) return "(evaluate)\n";
    if (command.startsWith(":foreach s in=[/console inspect as-value request=syntax path=interface,ethernet,switch,rule,add,protocol]"))
        return `${PROTOCOLS}\n`;
    if (command.startsWith(':put (([:len [/system scheduler find name="apply-rollback"]] = 0)'))
        return `${restored.length > 1 ? restored.shift()! : restored[0]!}\n`;
    if (command === REFUSED) return "failure: need at least one slave interface\n";
    return "";
});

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

test("If the device does not list a switch rule protocol, the apply stops before the backup, because :parse accepts the protocol", async () => {
    await expect(platform.apply(device, [device], planOf(switchRule("esp")), options)).rejects.toThrow(
        "probe: The device has no switch rule protocol with the name esp. The device accepts a number, dccp,"
    );
    expect(fake.commands.some((command) => command.startsWith("/system backup save"))).toBe(false);
    expect(fake.commands).not.toContain(switchRule("esp"));
});

test("The guard accepts a name or a number that the device lists", async () => {
    await platform.apply(device, [device], planOf(switchRule("ipsec-esp"), switchRule("50")), options);

    expect(fake.commands).toContain(switchRule("ipsec-esp"));
    expect(fake.commands).toContain(switchRule("50"));
});

test("If the device rejects a command, it restores the backup. After the restart with the backup, Circuit removes the backup", async () => {
    restored = ["false", "true"];

    const apply = platform.apply(device, [device], planOf("/system identity set name=edge-01", REFUSED), options);
    await expect(apply).rejects.toThrow(
        /The apply stopped, and the device loaded pre-apply-\d+\. The device started again with the backup, and Circuit removed it/
    );

    const load = fake.commands.findIndex((command) => command.startsWith("/system backup load name=pre-apply-"));
    expect(load).toBeGreaterThan(fake.commands.indexOf(REFUSED));
    expect(fake.commands.at(-1)).toBe('/file remove [find name~"^pre-apply-[0-9]+.backup"]');
});

test("If the device does not show the restore, the backup stays for the rollback, and the message tells the user how to remove it", async () => {
    restored = ["false"];
    RouterOsGuard.restoredWaitMs = 50;

    await expect(platform.apply(device, [device], planOf(REFUSED), options)).rejects.toThrow("The next apply removes it");
    expect(fake.commands).not.toContain('/file remove [find name~"^pre-apply-[0-9]+.backup"]');
});

test("If the device cannot parse a command, the apply stops before the backup, and the error gives the command and the answer", async () => {
    await expect(platform.apply(device, [device], planOf(UNKNOWN), options)).rejects.toThrow(
        `probe: The device cannot parse ${UNKNOWN}\n    syntax error (line 1 column 12)`
    );
    expect(fake.commands.some((command) => command.startsWith("/system backup save"))).toBe(false);
    expect(fake.commands).not.toContain(UNKNOWN);
});

test("While the device restarts, a login or a command can fail, and Circuit tries again until the device runs the backup", async () => {
    const answers = [
        async () => {
            throw new Error("the connection closed");
        },
        async () => "true",
        async () => "",
    ];
    let logins = 0;
    let closed = 0;
    const open = async () => {
        if (!logins++) throw new Error("the device does not answer");
        return {
            run: () => answers.shift()!(),
            end: () => {
                closed++;
            },
        };
    };

    const removed = await RouterOsGuard.removeRestored(open, "pre-apply-202610231000", Date.now(), 10);
    expect(removed).toBe("The device started again with the backup, and Circuit removed it.");
    expect([logins, closed, answers.length]).toEqual([3, 2, 0]);
});
