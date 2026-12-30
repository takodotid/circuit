import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";
import { FortiOsBgpSessions } from "../../src/platforms/fortios/bgp-sessions";
import { Fixtures } from "../fixtures";
import { FakeSshDevice } from "./fake-ssh";

const platform = Platforms.get("fortios");
const firewall = Fixtures.device("platforms--example-firewall");
const [ipv4, ipv6, internal] = Object.values(firewall.routing!.bgp!.neighbors!);
const withNeighbors: Device = {
    ...firewall,
    routing: {
        ...firewall.routing,
        bgp: {
            ...firewall.routing!.bgp!,
            neighbors: { cogent: { ...ipv4!, remote_as: 174 }, "cogent-v6": { ...ipv6!, remote_as: 174 }, internal: internal! },
        },
    },
};
const quick = { bgp: { seconds: 0.5, every: 0.05 } };
const noPlan = { steps: [], problems: [] };

const V4 = FortiOsBgpSessions.SUMMARY.ipv4;
const V6 = FortiOsBgpSessions.SUMMARY.ipv6;

const V4_UP = [
    "BGP router identifier 198.51.100.255, local AS number 64500",
    "BGP table version is 5",
    "1 BGP AS-PATH entries",
    "0 BGP community entries",
    "",
    "Neighbor        V         AS MsgRcvd MsgSent   TblVer  InQ OutQ Up/Down  State/PfxRcd",
    "192.0.2.130     4      64500       0       0        0    0    0 never    Active",
    "203.0.113.9     4        174   12034   11876        5    0    0 3d04h12m      812",
    "",
    "Total number of neighbors 2",
    "",
].join("\r\n");

const V6_UP = [
    "BGP router identifier 198.51.100.255, local AS number 64500",
    "BGP table version is 2",
    "1 BGP AS-PATH entries",
    "0 BGP community entries",
    "",
    "Neighbor        V         AS MsgRcvd MsgSent   TblVer  InQ OutQ Up/Down  State/PfxRcd",
    "2001:db8:fff0::1",
    "                4        174    9021    8840        2    0    0 3d04h11m      140",
    "",
    "Total number of neighbors 1",
    "",
].join("\r\n");

const V4_LIMIT = V4_UP.replace("3d04h12m      812", "never    Idle (PfxCt)");

let answers: Record<string, string>;
let v4Reads: string[];

const fake = new FakeSshDevice(
    "netops",
    (command) => {
        if (command === V4) return v4Reads.length > 1 ? v4Reads.shift()! : v4Reads[0]!;
        return answers[command] ?? "\r\ncommand parse error before 'x'\r\nCommand fail. Return code -61\r\n";
    },
    { banner: "example-firewall # ", prompt: () => "example-firewall # " }
);

let device: Device;

beforeAll(async () => {
    process.env.EXAMPLE_NETOPS_PASSWORD = FakeSshDevice.PASSWORD;
    device = { ...withNeighbors, connection: { host: "127.0.0.1", port: await fake.listen(), user: "netops" } };
});

beforeEach(() => {
    answers = { [V6]: V6_UP };
    v4Reads = [V4_UP];
});

afterAll(() => {
    delete process.env.EXAMPLE_NETOPS_PASSWORD;
    fake.close();
});

async function read(target: Device = device): Promise<Awaited<ReturnType<NonNullable<typeof platform.bgpSessions>>>> {
    const session = await platform.session(target);
    try {
        return await platform.bgpSessions!(target, session);
    } finally {
        session.close();
    }
}

test("when the summary of an address family gives a number of prefixes for a neighbor, its session is up", async () => {
    const count = fake.commands.length;

    expect(await read()).toEqual([
        { neighbor: "cogent", remote: "203.0.113.9", established: true, prefixes: "812", uptime: "3d04h12m" },
        { neighbor: "cogent-v6", remote: "2001:db8:fff0::1", established: true, prefixes: "140", uptime: "3d04h11m" },
        { neighbor: "internal", remote: "192.0.2.130", established: false, prefixes: "-", uptime: "-", reason: "Active" },
    ]);
    expect(fake.commands.slice(count)).toEqual([V4, V6]);
});

test("when a neighbor is above its prefix limit, its session is down and gives that cause", async () => {
    v4Reads = [V4_LIMIT];

    const [cogent] = await read();
    expect(cogent).toEqual({
        neighbor: "cogent",
        remote: "203.0.113.9",
        established: false,
        prefixes: "-",
        uptime: "-",
        reason: "limit exceeded",
        limit: {},
    });
});

test("in multi-VDOM mode, Circuit reads the summaries in root, and no neighbor has a session without BGP there", async () => {
    const multi: Device = { ...device, system: { ...device.system, vdoms: { management: { name: "mgmt", interfaces: [] } } } };
    answers = { "config vdom": "", "edit root": "current vf=root:0\r\n", [V6]: "", end: "" };
    v4Reads = [""];
    const lines = fake.shellLines.length;

    expect(await read(multi)).toEqual([
        { neighbor: "cogent", remote: "-", established: false, prefixes: "-", uptime: "no session" },
        { neighbor: "cogent-v6", remote: "-", established: false, prefixes: "-", uptime: "no session" },
        { neighbor: "internal", remote: "-", established: false, prefixes: "-", uptime: "no session" },
    ]);
    expect(fake.shellLines.slice(lines)).toEqual(["config vdom", "edit root", V4, V6, "end"]);
});

test("when the device rejects the summary command, the error shows the reply of the device", async () => {
    answers = {};

    await expect(read()).rejects.toThrow("The device rejected the command for its BGP summary: command parse error before 'x'");
});

test("after an apply, Circuit names each session that did not come back, and tells you to clear a session above its limit", async () => {
    const down = V4_UP.replace("3d04h12m      812", "00:00:12 Connect");

    v4Reads = [V4_UP, down, down, V4_UP];
    expect(await (await platform.health!(device, noPlan, quick)).run()).toEqual([]);

    v4Reads = [V4_UP, down];
    expect(await (await platform.health!(device, noPlan, quick)).run()).toEqual([
        "BGP session cogent was established before the apply and is not 0.5 s after it (Connect). Look with: circuit bgp example-firewall",
    ]);

    v4Reads = [V4_UP, V4_LIMIT];
    expect(await (await platform.health!(device, noPlan, quick)).run()).toEqual([
        "BGP session cogent was established before the apply and closed on its limit: the neighbor sends more prefixes than its limit. Find the cause, then: clear the session on the device",
    ]);
});
