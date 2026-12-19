import { expect, test } from "bun:test";
import { DEVICE } from "../../src/config/keys";
import type { Shape } from "../../src/config/keys";
import type { Device } from "../../src/model";
import { EosMonitoring } from "../../src/platforms/eos/monitoring";

/** A core router of Terramix: ports with addresses in the main table and in a VRF, a LAG, and a loopback. */
const core = {
    name: "core-01",
    site: "lab",
    platform: "eos",
    model: "DCS-7060CX-32S",
    connection: { user: "admin", console: { port: "/dev/cu.usbserial-1110", baud: 9600 } },
    interfaces: {
        ethernet: {
            "100g-1": { addresses: ["198.51.100.1/31"] },
            "100g-2": { in_lag: "uplink" },
            "100g-3": { addresses: ["203.0.113.1/31"], vrf: "customers" },
            "100g-4": { addresses: ["192.0.2.65/31"] },
            "1g-1": { addresses: ["192.0.2.1/24"] },
        },
        lag: { uplink: { addresses: ["192.0.2.33/31"] } },
        loopback: { lo0: { addresses: ["192.0.2.255/32", "2001:db8::1/128"] } },
    },
    routing: { vrfs: { customers: {} } },
} as Device;

const withMonitoring = (monitoring: Device["monitoring"]): Device => ({ ...core, monitoring });
const withSystem = (system: Device["system"]): Device => ({ ...core, system });

const QUIET = "no ip icmp redirect";

const COMMUNITY = { secret: "TERRAMIX_SNMP_COMMUNITY" };
const AUTH_KEY = { secret: "TERRAMIX_SNMP_AUTH" };
const PRIVACY_KEY = { secret: "TERRAMIX_SNMP_PRIVACY" };

test("a device with none of these keys is quiet: it sends no ICMP redirects, and nothing else is written", () => {
    expect(EosMonitoring.lines(core)).toEqual([QUIET]);
    expect(EosMonitoring.interfaceLines(core, "100g-1")).toEqual([]);
    expect(EosMonitoring.refused(core)).toEqual([]);
});

test("ICMP redirects stay at EOS's own default only when the config asks for them", () => {
    expect(EosMonitoring.lines(withSystem({ ip_stack: { icmp_redirects: true } }))).toEqual([]);
    expect(EosMonitoring.lines(withSystem({ ip_stack: { icmp_redirects: false } }))).toEqual([QUIET]);
});

test("name servers go to a VRF, and each is a priority behind the one before it, as its order says", () => {
    expect(EosMonitoring.lines(withSystem({ dns: { servers: ["192.0.2.53", "2001:DB8::53"] } }))).toEqual([
        "ip name-server vrf default 192.0.2.53",
        "ip name-server vrf default 2001:db8::53 priority 1",
        QUIET,
    ]);
    expect(EosMonitoring.lines(withSystem({ dns: { servers: ["192.0.2.53", "192.0.2.54", "192.0.2.55"], vrf: "customers" } }))).toEqual([
        "ip name-server vrf customers 192.0.2.53",
        "ip name-server vrf customers 192.0.2.54 priority 1",
        "ip name-server vrf customers 192.0.2.55 priority 2",
        QUIET,
    ]);
});

test("time sources share one VRF, the first is the preferred one when there are several, and a name stays a name", () => {
    expect(
        EosMonitoring.lines(withSystem({ ntp: { servers: ["192.0.2.123/32", "2001:DB8::123", "ntp.novaram.example"], vrf: "customers" } }))
    ).toEqual([
        "ntp server vrf customers 192.0.2.123 prefer",
        "ntp server vrf customers 2001:db8::123",
        "ntp server vrf customers ntp.novaram.example",
        QUIET,
    ]);
    expect(EosMonitoring.lines(withSystem({ ntp: { servers: ["192.0.2.123"] } }))).toEqual(["ntp server 192.0.2.123", QUIET]);
});

test("the switch answers time queries on every interface when the config says so", () => {
    const serving = { ...withSystem({ ntp: { servers: ["192.0.2.123"] } }), services: { ntp_server: true } } as Device;
    expect(EosMonitoring.lines(serving)).toEqual(["ntp server 192.0.2.123", "ntp serve all", QUIET]);
    expect(EosMonitoring.refused(serving)).toEqual([]);

    const alone = { ...core, services: { ntp_server: true } } as Device;
    expect(EosMonitoring.lines(alone)).toEqual(["ntp serve all", QUIET]);
    expect(EosMonitoring.refused(alone)).toEqual([
        "services.ntp_server without system.ntp, EOS answers time queries only while it takes time from servers: write system.ntp",
    ]);
});

test("a collector takes its VRF and port in the form EOS prints, and a port at EOS's own default is left out", () => {
    const syslog = withMonitoring({
        syslog: [
            { address: "192.0.2.10", level: "notice" },
            { address: "198.51.100.10", level: "notice", port: 1514, vrf: "customers" },
            { address: "2001:DB8::10", level: "notice", port: 514 },
        ],
    });
    expect(EosMonitoring.lines(syslog)).toEqual([
        "logging trap notifications",
        "logging host 192.0.2.10",
        "logging vrf customers host 198.51.100.10 1514",
        "logging host 2001:db8::10",
        QUIET,
    ]);
    expect(EosMonitoring.refused(syslog)).toEqual([]);
});

test("EOS's own trap level, informational, doesn't print", () => {
    expect(EosMonitoring.lines(withMonitoring({ syslog: [{ address: "192.0.2.10", level: "info" }] }))).toEqual([
        "logging host 192.0.2.10",
        QUIET,
    ]);
});

test("a log kept on the switch is the buffer's level, and EOS prints nothing for the level it keeps otherwise", () => {
    expect(EosMonitoring.lines(withSystem({ logging: { local: { level: "warning" } } }))).toEqual(["logging buffered warnings", QUIET]);
    expect(EosMonitoring.lines(withSystem({ logging: { local: { level: "debug" } } }))).toEqual([QUIET]);
});

test("syslog refuses collectors that differ in level, and TLS, which needs an SSL profile", () => {
    const syslog = withMonitoring({
        syslog: [
            { address: "192.0.2.10", level: "notice", transport_security: { ca_certificate: "terramix-ca" } },
            { address: "192.0.2.11", level: "error" },
        ],
    });
    expect(EosMonitoring.refused(syslog)).toEqual([
        "monitoring.syslog, EOS sends every collector the same levels: give each the same `level`",
        "monitoring.syslog[0].transport_security, TLS needs an SSL profile, which Circuit doesn't build on EOS yet: remove it to send over UDP",
    ]);
});

const polling = withMonitoring({
    snmp: {
        community: COMMUNITY,
        contact: "noc@terramix.example",
        location: "San Jose, rack 12",
        allow: ["192.0.2.0/24", "198.51.100.7/32", "2001:db8:100::/48"],
    },
});

test("SNMP answers its sources through one standard ACL for each family, set on the agent", () => {
    expect(EosMonitoring.lines(polling)).toEqual([
        "ip access-list standard circuit-snmp",
        "   10 permit 192.0.2.0/24",
        "   20 permit host 198.51.100.7",
        "ipv6 access-list standard circuit-snmp6",
        "   10 permit 2001:db8:100::/48",
        "snmp-server ipv4 access-list circuit-snmp",
        "snmp-server ipv6 access-list circuit-snmp6",
        "snmp-server contact noc@terramix.example",
        "snmp-server location San Jose, rack 12",
        "snmp-server community <secret:TERRAMIX_SNMP_COMMUNITY> ro",
        QUIET,
    ]);
    expect(EosMonitoring.refused(polling)).toEqual([]);
});

test("SNMP takes management.allow when it has no sources of its own, and none when neither is set", () => {
    const shared = { ...withMonitoring({ snmp: { community: COMMUNITY } }), management: { allow: ["192.0.2.0/24"] } } as Device;
    expect(EosMonitoring.lines(shared)).toEqual([
        "ip access-list standard circuit-snmp",
        "   10 permit 192.0.2.0/24",
        "ipv6 access-list standard circuit-snmp6",
        "snmp-server ipv4 access-list circuit-snmp",
        "snmp-server ipv6 access-list circuit-snmp6",
        "snmp-server community <secret:TERRAMIX_SNMP_COMMUNITY> ro",
        QUIET,
    ]);

    const own = { ...shared, monitoring: { snmp: { community: COMMUNITY, allow: ["198.51.100.0/24"] } } } as Device;
    expect(EosMonitoring.lines(own).slice(0, 2)).toEqual(["ip access-list standard circuit-snmp", "   10 permit 198.51.100.0/24"]);

    expect(EosMonitoring.lines(withMonitoring({ snmp: { community: COMMUNITY } }))).toEqual([
        "snmp-server community <secret:TERRAMIX_SNMP_COMMUNITY> ro",
        QUIET,
    ]);
});

test("SNMP in a VRF answers there alone, and its ACLs are set on that VRF", () => {
    const vrf = withMonitoring({ snmp: { community: COMMUNITY, vrf: "customers", allow: ["192.0.2.0/24"] } });
    expect(EosMonitoring.lines(vrf)).toEqual([
        "ip access-list standard circuit-snmp",
        "   10 permit 192.0.2.0/24",
        "ipv6 access-list standard circuit-snmp6",
        "snmp-server ipv4 access-list circuit-snmp vrf customers",
        "snmp-server ipv6 access-list circuit-snmp6 vrf customers",
        "snmp-server community <secret:TERRAMIX_SNMP_COMMUNITY> ro",
        "snmp-server vrf customers",
        "no snmp-server vrf default",
        QUIET,
    ]);
});

const users = withMonitoring({
    snmp: {
        users: {
            poller: { auth: "sha256", auth_password: AUTH_KEY, privacy: "aes128", privacy_password: PRIVACY_KEY },
            legacy: { auth: "sha1", auth_password: AUTH_KEY, privacy: "des", privacy_password: PRIVACY_KEY },
        },
    },
});

test("an SNMPv3 user joins a group that reads the whole tree, with its secrets as markers", () => {
    expect(EosMonitoring.lines(users)).toEqual([
        "snmp-server view circuit iso included",
        "snmp-server group circuit v3 priv read circuit",
        "snmp-server user poller circuit v3 auth sha256 <secret:TERRAMIX_SNMP_AUTH> priv aes <secret:TERRAMIX_SNMP_PRIVACY>",
        "snmp-server user legacy circuit v3 auth sha <secret:TERRAMIX_SNMP_AUTH> priv des <secret:TERRAMIX_SNMP_PRIVACY>",
        QUIET,
    ]);
});

test("a trap receiver is written for each version it names, through the agent's VRF, and enables traps", () => {
    const traps = withMonitoring({
        snmp: {
            community: COMMUNITY,
            users: { poller: { auth: "sha256", auth_password: AUTH_KEY, privacy: "aes128", privacy_password: PRIVACY_KEY } },
            vrf: "customers",
            traps: [
                { address: "192.0.2.20", community: COMMUNITY },
                { address: "2001:DB8::20", port: 1162, user: "poller" },
                { address: "198.51.100.20", port: 162, community: COMMUNITY, user: "poller" },
            ],
        },
    });
    expect(EosMonitoring.lines(traps)).toEqual([
        "snmp-server community <secret:TERRAMIX_SNMP_COMMUNITY> ro",
        "snmp-server view circuit iso included",
        "snmp-server group circuit v3 priv read circuit notify circuit",
        "snmp-server user poller circuit v3 auth sha256 <secret:TERRAMIX_SNMP_AUTH> priv aes <secret:TERRAMIX_SNMP_PRIVACY>",
        "snmp-server vrf customers",
        "no snmp-server vrf default",
        "snmp-server host 192.0.2.20 vrf customers version 2c <secret:TERRAMIX_SNMP_COMMUNITY>",
        "snmp-server host 2001:db8::20 vrf customers version 3 priv poller udp-port 1162",
        "snmp-server host 198.51.100.20 vrf customers version 2c <secret:TERRAMIX_SNMP_COMMUNITY>",
        "snmp-server host 198.51.100.20 vrf customers version 3 priv poller",
        "snmp-server enable traps",
        QUIET,
    ]);
    expect(EosMonitoring.refused(traps)).toEqual([]);
});

test("SNMP refuses a port EOS doesn't listen on, and a trap user that doesn't exist", () => {
    const refused = withMonitoring({
        snmp: { community: COMMUNITY, port: 1161, traps: [{ address: "192.0.2.20", user: "poller" }] },
    });
    expect(EosMonitoring.refused(refused)).toEqual([
        "monitoring.snmp.port 1161, EOS answers SNMP on UDP 161 only: remove port",
        "monitoring.snmp.traps[0].user poller, no user of that name in monitoring.snmp.users: write one of its names",
    ]);

    expect(EosMonitoring.refused(withMonitoring({ snmp: { community: COMMUNITY, port: 161 } }))).toEqual([]);
});

const sflow = withMonitoring({
    flow_export: {
        protocol: "sflow",
        collectors: [{ address: "192.0.2.30" }, { address: "2001:DB8::30", port: 6100 }, { address: "198.51.100.30", port: 6343 }],
        sampling: 32_768,
    },
});

test("sFlow takes its rate, each collector, and runs; a port at sFlow's own is left out", () => {
    expect(EosMonitoring.lines(sflow)).toEqual([
        "sflow sample 32768",
        "sflow destination 192.0.2.30",
        "sflow destination 2001:db8::30 6100",
        "sflow destination 198.51.100.30",
        "sflow run",
        QUIET,
    ]);
    expect(EosMonitoring.interfaceLines(sflow, "100g-1")).toEqual([]);
});

test("a rate below 16384 needs the keyword EOS asks for it", () => {
    const fast = withMonitoring({ flow_export: { protocol: "sflow", collectors: [{ address: "192.0.2.30" }], sampling: 4096 } });
    expect(EosMonitoring.lines(fast).slice(0, 1)).toEqual(["sflow sample dangerous 4096"]);
});

test("with no rate, EOS keeps its own", () => {
    const plain = withMonitoring({ flow_export: { protocol: "sflow", collectors: [{ address: "192.0.2.30" }] } });
    expect(EosMonitoring.lines(plain)).toEqual(["sflow destination 192.0.2.30", "sflow run", QUIET]);
});

test("sFlow samples every port and LAG until told not to, so each one outside the list is told", () => {
    const watching = withMonitoring({
        flow_export: { protocol: "sflow", collectors: [{ address: "192.0.2.30" }], interfaces: ["100g-1", "uplink"] },
    });
    expect(EosMonitoring.interfaceLines(watching, "100g-1")).toEqual([]);
    expect(EosMonitoring.interfaceLines(watching, "100g-3")).toEqual(["no sflow enable"]);
    // A member is watched through its LAG.
    expect(EosMonitoring.interfaceLines(watching, "100g-2")).toEqual([]);
    expect(EosMonitoring.interfaceLines(watching, "uplink")).toEqual([]);
    expect(EosMonitoring.interfaceLines(watching, "lo0")).toEqual([]);
    // The management port has no sFlow to turn off.
    expect(EosMonitoring.interfaceLines(watching, "1g-1")).toEqual([]);

    const lagless = withMonitoring({ flow_export: { protocol: "sflow", collectors: [], interfaces: ["100g-2"] } });
    expect(EosMonitoring.interfaceLines(lagless, "uplink")).toEqual(["no sflow enable"]);
    expect(EosMonitoring.interfaceLines(lagless, "100g-2")).toEqual([]);
});

test("sFlow refuses other protocols, a rate EOS can't take, timeouts, and interfaces that are no port or LAG", () => {
    const ipfix = withMonitoring({ flow_export: { protocol: "ipfix", collectors: [{ address: "192.0.2.30" }] } });
    expect(EosMonitoring.refused(ipfix)).toEqual([
        "monitoring.flow_export.protocol ipfix, EOS exports IPFIX only through flow tracking, which Circuit doesn't build yet: write sflow",
    ]);
    expect(EosMonitoring.lines(ipfix)).toEqual([QUIET]);

    const rejected = withMonitoring({
        flow_export: {
            protocol: "sflow",
            collectors: [{ address: "192.0.2.30" }],
            sampling: 20_000_000,
            active_timeout: 60,
            idle_timeout: 15,
            interfaces: ["lo0", "1g-1", "100g-1"],
        },
    });
    expect(EosMonitoring.refused(rejected)).toEqual([
        "monitoring.flow_export.sampling 20000000, sFlow on EOS takes a whole number from 1 to 16777215: write a rate in that range",
        "monitoring.flow_export.active_timeout, sFlow sends packet samples and has no flow timeouts: remove it",
        "monitoring.flow_export.idle_timeout, sFlow sends packet samples and has no flow timeouts: remove it",
        "monitoring.flow_export.interfaces, lo0 is no port or LAG: EOS samples on Ethernet ports and port channels",
        "monitoring.flow_export.interfaces, 1g-1 is no port or LAG: EOS samples on Ethernet ports and port channels",
    ]);
});

test("probes are hosts of Connectivity Monitor: the main table's first, each VRF's in a block of its own", () => {
    const probes = withMonitoring({
        probes: {
            "aluxis-gateway": { target: "192.0.2.254", interval: 30 },
            "novaram-resolver": { target: "2001:DB8::53", interval: 30 },
            "customer-edge": { target: "203.0.113.2", interval: 30, vrf: "customers" },
        },
    });
    expect(EosMonitoring.lines(probes)).toEqual([
        QUIET,
        "monitor connectivity",
        "   interval 30",
        "   host aluxis-gateway",
        "      ip 192.0.2.254",
        "   host novaram-resolver",
        "      ip 2001:db8::53",
        "   vrf customers",
        "      host customer-edge",
        "         ip 203.0.113.2",
    ]);
    expect(EosMonitoring.refused(probes)).toEqual([]);
});

test("a probe's source address is the interface that holds it, as an interface set the host sends from", () => {
    const probes = withMonitoring({
        probes: {
            "aluxis-gateway": { target: "192.0.2.254", interval: 10, source_address: "192.0.2.255" },
            "customer-edge": { target: "203.0.113.2", interval: 10, source_address: "203.0.113.1", vrf: "customers" },
        },
    });
    expect(EosMonitoring.lines(probes).slice(1)).toEqual([
        "monitor connectivity",
        "   interface set aluxis-gateway Loopback0",
        "   host aluxis-gateway",
        "      local-interfaces aluxis-gateway address-only",
        "      ip 192.0.2.254",
        "   vrf customers",
        "      interface set customer-edge Ethernet3/1",
        "      host customer-edge",
        "         local-interfaces customer-edge address-only",
        "         ip 203.0.113.2",
    ]);
});

test("probes refuse intervals that differ or are out of range, a name with a space, and a source no interface holds", () => {
    const rejected = withMonitoring({
        probes: {
            "aluxis gateway": { target: "192.0.2.254", interval: 70_000 },
            "novaram-resolver": { target: "192.0.2.53", interval: 10, source_address: "198.51.100.99" },
            // The address is on a port in a VRF, and the probe is in the main table.
            "customer-edge": { target: "203.0.113.2", interval: 10, source_address: "203.0.113.1" },
        },
    });
    expect(EosMonitoring.refused(rejected)).toEqual([
        "monitoring.probes, EOS probes every host at one interval: give each the same `interval`",
        "monitoring.probes.aluxis gateway, EOS names a host with one word: write the name without spaces",
        "monitoring.probes.aluxis gateway.interval 70000, EOS takes 1 to 65535 seconds: write one in that range",
        "monitoring.probes.novaram-resolver.source_address 198.51.100.99, EOS sends from an interface and no port or interface in that VRF has it: write an address one has",
        "monitoring.probes.customer-edge.source_address 203.0.113.1, EOS sends from an interface and no port or interface in that VRF has it: write an address one has",
    ]);
});

test("optics are read whatever the config says, so only turning them off is refused", () => {
    expect(EosMonitoring.lines(withMonitoring({ transceivers: true }))).toEqual([QUIET]);
    expect(EosMonitoring.refused(withMonitoring({ transceivers: true }))).toEqual([]);
    expect(EosMonitoring.refused(withMonitoring({ transceivers: false }))).toEqual([
        "monitoring.transceivers false, EOS reads every optic's temperature, power, and voltage and can't stop: remove it",
    ]);
});

test("the system refuses what EOS has no command for: more name servers than priorities, SYN cookies, alarms, and log files", () => {
    const servers = Array.from({ length: 17 }, (_, index) => `192.0.2.${index + 1}` as const);
    const rejected = withSystem({
        dns: { servers },
        ip_stack: { syn_cookies: true },
        alarms: { fanFailure: { severity: "major" } },
        logging: { local: { level: "info", files: 5, lines_per_file: 10_000 } },
    });
    expect(EosMonitoring.refused(rejected)).toEqual([
        "system.dns.servers, EOS ranks at most 16 name servers: write fewer",
        "system.logging.local.files, EOS keeps one buffer in memory, sized in messages, and rotates no files: remove it",
        "system.logging.local.lines_per_file, EOS keeps one buffer in memory, sized in messages, and rotates no files: remove it",
        "system.ip_stack.syn_cookies, EOS has no command for SYN cookies: remove it",
        "system.alarms.fanFailure, EOS has no command to change the severity of an alarm: remove it",
    ]);
});

/** Follows a key pattern through the shape of a device's keys: a name is `*`, and a list's item is `[]`. */
function shapeAt(pattern: string): Shape | undefined {
    let shape: Shape | undefined = DEVICE;
    for (const step of pattern.replaceAll("[]", ".[]").split(".")) {
        if (shape === undefined || shape === 0) return undefined;
        const items: [string, Shape][] = Object.entries(shape);
        shape = step === "[]" ? (Array.isArray(shape) ? items[0]?.[1] : undefined) : items.find(([key]) => key === step)?.[1];
    }

    return shape;
}

// A pattern with a typo would leave its key refused as not built, and nothing renders it.
test("every key EosMonitoring renders is a key of the language", () => {
    const unknown = EosMonitoring.RENDERED.filter((pattern) => shapeAt(pattern) === undefined);
    expect(unknown).toEqual([]);
});
