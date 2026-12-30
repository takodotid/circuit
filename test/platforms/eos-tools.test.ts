import { expect, spyOn, test } from "bun:test";
import type { Device } from "../../src/model";
import { Platforms } from "../../src/platforms";
import type { ReadSession } from "../../src/platforms/platform";
import { EosTools } from "../../src/platforms/eos/tools";
import { FakeSshDevice } from "./fake-ssh";

const platform = Platforms.get("eos");

const device = {
    name: "lab-7060",
    site: "lab",
    platform: "eos",
    model: "DCS-7060CX-32S",
    connection: { user: "admin" },
    routing: {
        bgp: {
            asn: 64500,
            neighbors: {
                terramix: { address: "203.0.113.5", remote_as: 64500 },
                "terramix-v6": { address: "2001:DB8:FFFF::5", remote_as: 64500 },
                "novaram-guests": { address: "198.51.100.7", remote_as: 64496, vrf: "guests" },
            },
        },
    },
} as Device;

const SUMMARY_V4 = `{
    "vrfs": {
        "default": {
            "vrf": "default",
            "routerId": "203.0.113.1",
            "asn": "64500",
            "peers": {
                "203.0.113.5": {
                    "version": 4,
                    "msgReceived": 0,
                    "msgSent": 0,
                    "inMsgQueue": 0,
                    "outMsgQueue": 0,
                    "asn": "64500",
                    "prefixAccepted": 0,
                    "prefixReceived": 0,
                    "upDownTime": 1797708622.496202,
                    "underMaintenance": false,
                    "peerState": "Active"
                }
            }
        }
    }
}`;

const SUMMARY_V6 = `{
    "vrfs": {
        "default": {
            "vrf": "default",
            "routerId": "203.0.113.1",
            "asn": "64500",
            "peers": {
                "2001:db8:ffff::5": {
                    "version": 4,
                    "msgReceived": 0,
                    "msgSent": 0,
                    "inMsgQueue": 0,
                    "outMsgQueue": 0,
                    "asn": "64500",
                    "prefixAccepted": 0,
                    "prefixReceived": 0,
                    "upDownTime": 1797708622.51261,
                    "underMaintenance": false,
                    "peerState": "Active"
                }
            }
        }
    }
}`;

const VERSION = `{
    "mfgName": "Arista",
    "modelName": "DCS-7060CX-32S-R",
    "version": "4.29.7M",
    "bootupTimestamp": 1797702061.6759937,
    "uptime": 6012.82,
    "isIntlVersion": false
}`;
const NOW = 1_797_708_074;

const CLOCK = `Sun Dec 20 02:22:10 2026
Timezone: Asia/Jakarta
Clock source: local
`;

const LOG_30_MINUTES = `Dec 20 01:53:55 lab-7060 ConfigAgent: %SYS-5-CONFIG_SESSION_ENTERED: User admin entered configuration session circuit-1797706488295 on con0 (0.0.0.0)
Dec 20 01:54:30 lab-7060 ConfigAgent: %SYS-5-CONFIG_SESSION_COMMIT_TIMER_STARTED: User admin committed session circuit-1797706488295 on con0 (0.0.0.0), with timer 0:5:0(hr:min:sec).
Dec 20 01:54:30 lab-7060 Rib-vrf-vrf-guests[6874]: %OSPF3-5-CONVERGED: OSPF3 in VRF guests has converged for AF IPv6 and its routes are in FIB
Dec 20 01:54:31 lab-7060 Rib: %ISIS-5-CONVERGED: ISIS in VRF default has converged and its routes are in FIB
Dec 20 01:54:31 lab-7060 Rib: %BGP-5-CONVERGED: BGP in VRF default has converged and its routes are in FIB
Dec 20 01:54:38 lab-7060 ConfigAgent: %SYS-5-CONFIG_SESSION_COMMIT_SUCCESS: User admin committed configuration session circuit-1797706488295 successfully on con0 (0.0.0.0)
`;

const LIMIT_LOG = `Dec 19 15:01:32 lab-7060 Rib: %BGP-5-IF-MAXROUTESLIMIT: Peer 203.0.113.5 (AS 64500) has exceeded its configured maximum total number of routes (1000); Put into idle state forever
Dec 19 15:01:32 lab-7060 Rib: %BGP-3-NOTIFICATION: sent to neighbor 203.0.113.5 (AS 64500) 6/1 (Cease/maximum number of prefixes reached) 0 bytes
Dec 19 15:01:32 lab-7060 Rib: %BGP-5-ADJCHANGE: peer 203.0.113.5 (AS 64500) old state Established event Stop new state Idle
`;

type Peers = Record<string, object>;

function summary(vrfs: Record<string, Peers>): string {
    return JSON.stringify({
        vrfs: Object.fromEntries(Object.entries(vrfs).map(([vrf, peers]) => [vrf, { asn: "64500", vrf, peers }])),
    });
}

const peer = (state: string, extra: object = {}) => ({ peerState: state, prefixReceived: 0, upDownTime: NOW - 60, ...extra });

const IPV4 = "show ip bgp summary vrf all | json";
const IPV6 = "show ipv6 bgp summary vrf all | json";

function login(answers: Record<string, string>): { session: ReadSession; commands: string[] } {
    const commands: string[] = [];
    const session: ReadSession = {
        run: async (command) => {
            commands.push(command);
            const answer = answers[command];
            if (answer === undefined) throw new Error(`the test has no answer for: ${command}`);
            return answer;
        },
        close: () => {},
    };

    return { session, commands };
}

test("a switch that cannot print JSON for a command gives an error, which contains its answer", async () => {
    const { session } = login({
        [IPV4]: `{
    "errors": [
        "Invalid requested version for ModelMetaClass: no such revision 3, most current is 2",
        "Not supported"
    ]
}`,
    });

    await expect(EosTools.bgpSessions(device, session)).rejects.toThrow(`${IPV4} did not answer with JSON`);
});

test("neighbors that did not start a session are down, and a neighbor of a VRF without a peer has no session", async () => {
    const { session, commands } = login({ [IPV4]: SUMMARY_V4, [IPV6]: SUMMARY_V6 });

    expect(await EosTools.bgpSessions(device, session)).toEqual([
        { neighbor: "terramix", remote: "203.0.113.5", established: false, prefixes: "-", uptime: "-", reason: "Active" },
        { neighbor: "terramix-v6", remote: "2001:db8:ffff::5", established: false, prefixes: "-", uptime: "-", reason: "Active" },
        { neighbor: "novaram-guests", remote: "-", established: false, prefixes: "-", uptime: "no session" },
    ]);
    expect(commands).toEqual([IPV4, IPV6]);
});

test("Circuit does not read a family that has no neighbor in the config", async () => {
    const onlyV4 = {
        ...device,
        routing: { bgp: { asn: 64500, neighbors: { terramix: { address: "203.0.113.5", remote_as: 64500 } } } },
    } as Device;
    const { session, commands } = login({ [IPV4]: SUMMARY_V4 });

    await EosTools.bgpSessions(onlyV4, session);

    expect(commands).toEqual([IPV4]);
});

test("an established session has its prefixes and its uptime, by the clock of the switch", async () => {
    const { session } = login({
        [IPV4]: summary({
            default: { "203.0.113.5": peer("Established", { prefixReceived: 812_345, upDownTime: NOW - 1595.4 }) },
            guests: { "198.51.100.7": peer("Established", { prefixReceived: 3, upDownTime: NOW - (3 * 86_400 + 4 * 3600 + 30) }) },
        }),
        [IPV6]: SUMMARY_V6,
        "show version | json": VERSION,
    });

    const [terramix, , guests] = await EosTools.bgpSessions(device, session);

    expect(terramix).toEqual({ neighbor: "terramix", remote: "203.0.113.5", established: true, prefixes: "812345", uptime: "00:26:35" });
    expect(guests).toEqual({
        neighbor: "novaram-guests",
        remote: "198.51.100.7 vrf guests",
        established: true,
        prefixes: "3",
        uptime: "3d04h",
    });
});

test("an idle session shows its cause, as the switch does", async () => {
    const { session } = login({
        [IPV4]: summary({
            default: { "203.0.113.5": peer("Idle", { peerStateIdleReason: "NoIf" }) },
            guests: { "198.51.100.7": peer("Connect") },
        }),
        [IPV6]: SUMMARY_V6,
    });

    const sessions = await EosTools.bgpSessions(device, session);

    expect(sessions.map(({ neighbor, reason }) => [neighbor, reason])).toEqual([
        ["terramix", "Idle(NoIf)"],
        ["terramix-v6", "Active"],
        ["novaram-guests", "Connect"],
    ]);
});

test("a session that is idle at its route limit is closed, with the limit and the time from the log", async () => {
    const { session, commands } = login({
        [IPV4]: summary({ default: { "203.0.113.5": peer("Idle", { peerStateIdleReason: "MaxPath" }) } }),
        [IPV6]: SUMMARY_V6,
        "show clock": CLOCK,
        "show logging | include BGP-": `${LIMIT_LOG}${LOG_30_MINUTES}`,
    });

    const [terramix] = await EosTools.bgpSessions(device, session);

    expect(terramix).toEqual({
        neighbor: "terramix",
        remote: "203.0.113.5",
        established: false,
        prefixes: "-",
        uptime: "-",
        reason: "limit exceeded",
        limit: { max: 1000, stopped: "2026-12-19 15:01:32", stoppedAt: Date.UTC(2026, 11, 19, 15, 1, 32) },
    });
    expect(commands).toContain("show logging | include BGP-");
});

test("a limit that is not in the log has no more data, and a limit line of a different peer is not for this peer", async () => {
    const other = LIMIT_LOG.replaceAll("203.0.113.5", "203.0.113.9");
    const { session } = login({
        [IPV4]: summary({ default: { "203.0.113.5": peer("Idle", { peerStateIdleReason: "MaxPath" }) } }),
        [IPV6]: SUMMARY_V6,
        "show clock": CLOCK,
        "show logging | include BGP-": other,
    });

    const [terramix] = await EosTools.bgpSessions(device, session);

    expect(terramix?.limit).toEqual({});
});

test("a limit line from December, when the month is January, is from the previous year", async () => {
    const { session } = login({
        [IPV4]: summary({ default: { "203.0.113.5": peer("Idle", { peerStateIdleReason: "MaxPath" }) } }),
        [IPV6]: SUMMARY_V6,
        "show clock": "Fri Jan  2 08:00:00 2026\nTimezone: UTC\n",
        "show logging | include BGP-": LIMIT_LOG.replaceAll("Dec 19 15:01:32", "Dec 31 23:59:58"),
    });

    const [terramix] = await EosTools.bgpSessions(device, session);

    expect(terramix?.limit?.stopped).toBe("2025-12-31 23:59:58");
});

test("the BGP log has the BGP lines of that time, with the time that the switch printed and a year from its clock", async () => {
    const { session, commands } = login({ "show clock": CLOCK, "show logging last 30 minutes": LOG_30_MINUTES });

    expect(await EosTools.bgpLog(session, 30)).toEqual([
        { at: "2026-12-20 01:54:31", message: "%BGP-5-CONVERGED: BGP in VRF default has converged and its routes are in FIB" },
    ]);
    expect(commands).toEqual(["show clock", "show logging last 30 minutes"]);
});

test("an incorrect answer to `show clock` stops the log, and the error contains the answer", async () => {
    const { session } = login({ "show clock": "% Invalid input\n" });

    await expect(EosTools.bgpLog(session, 30)).rejects.toThrow("Circuit cannot read the clock of the device: % Invalid input");
});

test("a clear opens each session that is closed at its limit, in its VRF, and does not change the other sessions", async () => {
    const limited = { peerStateIdleReason: "MaxPath" };
    const { session, commands } = login({
        [IPV4]: summary({
            default: { "203.0.113.5": peer("Idle", limited) },
            guests: { "198.51.100.7": peer("Idle", limited) },
        }),
        [IPV6]: summary({ default: { "2001:db8:ffff::5": peer("Established") } }),
        "clear ip bgp 203.0.113.5": "! Peerings for 203.0.113.5 were hard reset\n",
        "clear ip bgp 198.51.100.7 vrf guests": "",
    });
    const down = { established: false, prefixes: "-", uptime: "-" };

    await EosTools.bgpClearLimit(session, [
        { neighbor: "terramix", remote: "203.0.113.5", ...down },
        { neighbor: "terramix-v6", remote: "2001:db8:ffff::5", ...down },
        { neighbor: "novaram-guests", remote: "198.51.100.7 vrf guests", ...down },
    ]);

    expect(commands.filter((command) => command.startsWith("clear "))).toEqual([
        "clear ip bgp 203.0.113.5",
        "clear ip bgp 198.51.100.7 vrf guests",
    ]);
});

test("a clear that the CLI rejects gives an error with the neighbor and the answer", async () => {
    const { session } = login({
        [IPV4]: summary({ default: { "203.0.113.5": peer("Idle", { peerStateIdleReason: "MaxPath" }) } }),
        "clear ip bgp 203.0.113.5": "% Invalid input\n",
    });

    await expect(
        EosTools.bgpClearLimit(session, [{ neighbor: "terramix", remote: "203.0.113.5", established: false, prefixes: "-", uptime: "-" }])
    ).rejects.toThrow("Circuit cannot clear terramix: % Invalid input");
});

test("the adapter gives the BGP log, and clears a session at its limit, with the commands of EOS", async () => {
    const { session, commands } = login({
        "show clock": CLOCK,
        "show logging last 30 minutes": LOG_30_MINUTES,
        [IPV4]: summary({ default: { "203.0.113.5": peer("Idle", { peerStateIdleReason: "MaxPath" }) } }),
        "clear ip bgp 203.0.113.5": "",
    });

    expect((await platform.bgpLog!(session, 30)).map((line) => line.at)).toEqual(["2026-12-20 01:54:31"]);
    await platform.bgpClearLimit!(session, [
        { neighbor: "terramix", remote: "203.0.113.5", established: false, prefixes: "-", uptime: "-" },
    ]);
    expect(commands.at(-1)).toBe("clear ip bgp 203.0.113.5");
});

test("after an apply, Circuit waits for the sessions that were established before it", async () => {
    const answers = [peer("Established"), peer("Active"), peer("Established")];
    const commands: string[] = [];
    const reads = spyOn(platform, "session").mockImplementation(async () => ({
        run: async (command) => {
            commands.push(command);
            if (command === IPV4) return summary({ default: { "203.0.113.5": answers.shift()! } });
            return command === IPV6 ? summary({}) : VERSION;
        },
        close: () => {},
    }));

    try {
        const health = await platform.health!(device, { steps: [], problems: [] }, { bgp: { seconds: 0.2, every: 0.01 } });
        expect(await health.run()).toEqual([]);
        expect(commands.filter((command) => command === IPV4)).toHaveLength(3);
    } finally {
        reads.mockRestore();
    }
});

test("an answer without JSON gives an error, which contains the command and the answer", async () => {
    const { session } = login({ [IPV4]: "% Invalid input\n" });

    await expect(EosTools.bgpSessions(device, session)).rejects.toThrow(`${IPV4} did not answer with JSON: % Invalid input`);
});

test("`circuit exec` can send each command of the reads, but not `clear`", async () => {
    const limited = { peerStateIdleReason: "MaxPath" };
    const { session, commands } = login({
        [IPV4]: summary({ default: { "203.0.113.5": peer("Idle", limited), "203.0.113.6": peer("Established") } }),
        [IPV6]: SUMMARY_V6,
        "show version | json": VERSION,
        "show clock": CLOCK,
        "show logging | include BGP-": LIMIT_LOG,
        "show logging last 30 minutes": LOG_30_MINUTES,
        "clear ip bgp 203.0.113.5": "",
    });

    const sessions = await EosTools.bgpSessions(device, session);
    await EosTools.bgpLog(session, 30);
    await EosTools.bgpClearLimit(session, sessions);

    expect(commands.filter((command) => !platform.readOnly(command))).toEqual(["clear ip bgp 203.0.113.5"]);
});

test("the adapter reads BGP sessions through a real shell, with the echo and the prompt around the JSON", async () => {
    const fake = new FakeSshDevice(
        "admin",
        (command) => {
            if (command === "show version") return "Arista DCS-7060CX-32S-R\r\nSoftware image version: 4.29.7M\r\n";
            if (command === IPV4) return SUMMARY_V4;
            if (command === IPV6) return SUMMARY_V6;
            return "";
        },
        { banner: "\r\nlab-7060>", prompt: () => "\r\nlab-7060#" }
    );
    process.env.LAB_ADMIN_PASSWORD = FakeSshDevice.PASSWORD;

    try {
        const connected = {
            ...device,
            connection: { host: "127.0.0.1", port: await fake.listen(), user: "admin" },
            system: { users: { admin: { role: "admin", password: { secret: "LAB_ADMIN_PASSWORD" } } } },
        } as Device;

        const session = await platform.session(connected);
        try {
            expect((await platform.bgpSessions!(connected, session)).map((bgp) => bgp.reason)).toEqual(["Active", "Active", undefined]);
        } finally {
            session.close();
        }
    } finally {
        delete process.env.LAB_ADMIN_PASSWORD;
        fake.close();
    }
}, 60_000);
