import { expect, test } from "bun:test";
import { DEVICE } from "../../src/config/keys";
import type { Shape } from "../../src/config/keys";
import type { Device } from "../../src/model";
import { EosMonitoring } from "../../src/platforms/eos/monitoring";

const core = {
    name: "core-01",
    site: "lab",
    platform: "eos",
    model: "DCS-7060CX-32S",
    connection: { user: "admin", console: { port: "/dev/cu.usbserial-1110", baud: 9600 } },
    interfaces: {
        ethernet: {
            "qsfp-1": { addresses: ["198.51.100.1/31"] },
            "qsfp-2": { in_lag: "uplink" },
            "qsfp-3": { addresses: ["203.0.113.1/31"], vrf: "customers" },
            "qsfp-4": { addresses: ["192.0.2.65/31"] },
            "mgmt-1": { addresses: ["192.0.2.1/24"] },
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

test("a device without these keys sends no ICMP redirects, and has no other lines", () => {
    expect(EosMonitoring.lines(core)).toEqual([QUIET]);
    expect(EosMonitoring.interfaceLines(core, "qsfp-1")).toEqual([]);
    expect(EosMonitoring.refused(core)).toEqual([]);
});

test("ICMP redirects keep the default of EOS only when the config has them", () => {
    expect(EosMonitoring.lines(withSystem({ ip_stack: { icmp_redirects: true } }))).toEqual([]);
    expect(EosMonitoring.lines(withSystem({ ip_stack: { icmp_redirects: false } }))).toEqual([QUIET]);
});

test("name servers go to a VRF, and each has the priority of its position in the list", () => {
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

test("time sources use one VRF, the first of many is the preferred source, and a name stays a name", () => {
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

test("the switch answers time queries on all interfaces when the config has the time server", () => {
    const serving = { ...withSystem({ ntp: { servers: ["192.0.2.123"] } }), services: { ntp_server: true } } as Device;
    expect(EosMonitoring.lines(serving)).toEqual(["ntp server 192.0.2.123", "ntp serve all", QUIET]);
    expect(EosMonitoring.refused(serving)).toEqual([]);

    const alone = { ...core, services: { ntp_server: true } } as Device;
    expect(EosMonitoring.lines(alone)).toEqual(["ntp serve all", QUIET]);
    expect(EosMonitoring.refused(alone)).toEqual([
        "services.ntp_server without system.ntp: EOS answers time queries only while it gets the time from servers. Write system.ntp.",
    ]);
});

test("a collector has its VRF and port in the format of EOS, and the default port does not print", () => {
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

test("the default trap level of EOS, informational, does not print", () => {
    expect(EosMonitoring.lines(withMonitoring({ syslog: [{ address: "192.0.2.10", level: "info" }] }))).toEqual([
        "logging host 192.0.2.10",
        QUIET,
    ]);
});

test("a local log sets the level of the buffer, and EOS does not print the default level", () => {
    expect(EosMonitoring.lines(withSystem({ logging: { local: { level: "warning" } } }))).toEqual(["logging buffered warnings", QUIET]);
    expect(EosMonitoring.lines(withSystem({ logging: { local: { level: "debug" } } }))).toEqual([QUIET]);
});

test("Circuit rejects syslog collectors with different levels, and TLS, because it must have an SSL profile", () => {
    const syslog = withMonitoring({
        syslog: [
            { address: "192.0.2.10", level: "notice", transport_security: { ca_certificate: "terramix-ca" } },
            { address: "192.0.2.11", level: "error" },
        ],
    });
    expect(EosMonitoring.refused(syslog)).toEqual([
        "monitoring.syslog: EOS sends the same levels to all collectors. Write the same `level` for each collector.",
        "monitoring.syslog[0].transport_security: TLS needs an SSL profile, and Circuit does not build one on EOS at this time. If you remove this key, EOS sends the messages through UDP.",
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

test("SNMP answers its sources through one standard ACL for each family, which the agent uses", () => {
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

test("SNMP uses `management.allow` when it has no sources, and has no ACL without the two", () => {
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

test("SNMP in a VRF answers only there, and its ACLs are for that VRF", () => {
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

test("an SNMPv3 user joins a group that reads the full tree, and its secrets are markers", () => {
    expect(EosMonitoring.lines(users)).toEqual([
        "snmp-server view circuit iso included",
        "snmp-server group circuit v3 priv read circuit",
        "snmp-server user poller circuit v3 auth sha256 <secret:TERRAMIX_SNMP_AUTH> priv aes <secret:TERRAMIX_SNMP_PRIVACY>",
        "snmp-server user legacy circuit v3 auth sha <secret:TERRAMIX_SNMP_AUTH> priv des <secret:TERRAMIX_SNMP_PRIVACY>",
        QUIET,
    ]);
});

test("a trap receiver has a line for each version, uses the VRF of the agent, and enables traps", () => {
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

test("Circuit rejects a different SNMP port, and a trap user that is not in the config", () => {
    const refused = withMonitoring({
        snmp: { community: COMMUNITY, port: 1161, traps: [{ address: "192.0.2.20", user: "poller" }] },
    });
    expect(EosMonitoring.refused(refused)).toEqual([
        "monitoring.snmp.port 1161: EOS answers SNMP on UDP 161 only. Remove port.",
        "monitoring.snmp.traps[0].user poller: monitoring.snmp.users has no user with that name. Write the name of a user from it.",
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

test("sFlow has its rate, each collector, and a line to run it, and the default port does not print", () => {
    expect(EosMonitoring.lines(sflow)).toEqual([
        "sflow sample 32768",
        "sflow destination 192.0.2.30",
        "sflow destination 2001:db8::30 6100",
        "sflow destination 198.51.100.30",
        "sflow run",
        QUIET,
    ]);
    expect(EosMonitoring.interfaceLines(sflow, "qsfp-1")).toEqual([]);
});

test("a rate below 16384 must have the keyword that EOS uses for it", () => {
    const fast = withMonitoring({ flow_export: { protocol: "sflow", collectors: [{ address: "192.0.2.30" }], sampling: 4096 } });
    expect(EosMonitoring.lines(fast).slice(0, 1)).toEqual(["sflow sample dangerous 4096"]);
});

test("without a rate, EOS keeps its default rate", () => {
    const plain = withMonitoring({ flow_export: { protocol: "sflow", collectors: [{ address: "192.0.2.30" }] } });
    expect(EosMonitoring.lines(plain)).toEqual(["sflow destination 192.0.2.30", "sflow run", QUIET]);
});

test("sFlow samples all ports and LAGs by default, thus each one that is not in the list gets a line", () => {
    const watching = withMonitoring({
        flow_export: { protocol: "sflow", collectors: [{ address: "192.0.2.30" }], interfaces: ["qsfp-1", "uplink"] },
    });
    expect(EosMonitoring.interfaceLines(watching, "qsfp-1")).toEqual([]);
    expect(EosMonitoring.interfaceLines(watching, "qsfp-3")).toEqual(["no sflow enable"]);
    expect(EosMonitoring.interfaceLines(watching, "qsfp-2")).toEqual([]);
    expect(EosMonitoring.interfaceLines(watching, "uplink")).toEqual([]);
    expect(EosMonitoring.interfaceLines(watching, "lo0")).toEqual([]);
    expect(EosMonitoring.interfaceLines(watching, "mgmt-1")).toEqual([]);

    const lagless = withMonitoring({ flow_export: { protocol: "sflow", collectors: [], interfaces: ["qsfp-2"] } });
    expect(EosMonitoring.interfaceLines(lagless, "uplink")).toEqual(["no sflow enable"]);
    expect(EosMonitoring.interfaceLines(lagless, "qsfp-2")).toEqual([]);
});

test("Circuit rejects other flow protocols, a rate that EOS cannot use, timeouts, and incorrect interfaces", () => {
    const ipfix = withMonitoring({ flow_export: { protocol: "ipfix", collectors: [{ address: "192.0.2.30" }] } });
    expect(EosMonitoring.refused(ipfix)).toEqual([
        "monitoring.flow_export.protocol ipfix: EOS exports IPFIX only through flow tracking, and Circuit does not build that at this time. Write sflow.",
    ]);
    expect(EosMonitoring.lines(ipfix)).toEqual([QUIET]);

    const rejected = withMonitoring({
        flow_export: {
            protocol: "sflow",
            collectors: [{ address: "192.0.2.30" }],
            sampling: 20_000_000,
            active_timeout: 60,
            idle_timeout: 15,
            interfaces: ["lo0", "mgmt-1", "qsfp-1"],
        },
    });
    expect(EosMonitoring.refused(rejected)).toEqual([
        "monitoring.flow_export.sampling 20000000: sFlow on EOS accepts an integer from 1 to 16777215. Write a rate in that range.",
        "monitoring.flow_export.active_timeout: sFlow sends packet samples and has no flow timeouts. Remove it.",
        "monitoring.flow_export.idle_timeout: sFlow sends packet samples and has no flow timeouts. Remove it.",
        "monitoring.flow_export.interfaces: lo0 is not a port or LAG. EOS samples only on Ethernet ports and port channels.",
        "monitoring.flow_export.interfaces: mgmt-1 is not a port or LAG. EOS samples only on Ethernet ports and port channels.",
    ]);
});

test("probes are hosts of Connectivity Monitor, and each VRF has a block after the primary table", () => {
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

test("the source address of a probe is an interface set with the interface that has the address", () => {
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

test("Circuit rejects probes with different or incorrect intervals, a name with a space, or an unknown source", () => {
    const rejected = withMonitoring({
        probes: {
            "aluxis gateway": { target: "192.0.2.254", interval: 70_000 },
            "novaram-resolver": { target: "192.0.2.53", interval: 10, source_address: "198.51.100.99" },
            "customer-edge": { target: "203.0.113.2", interval: 10, source_address: "203.0.113.1" },
        },
    });
    expect(EosMonitoring.refused(rejected)).toEqual([
        "monitoring.probes: EOS uses one interval for all hosts. Write the same `interval` for each host.",
        "monitoring.probes.aluxis gateway: EOS gives a host a name of one word. Write the name without spaces.",
        "monitoring.probes.aluxis gateway.interval 70000: EOS accepts 1 to 65535 seconds. Write a number in that range.",
        "monitoring.probes.novaram-resolver.source_address 198.51.100.99: EOS sends from an interface, and no port or interface in that VRF has this address. Write the address of an interface.",
        "monitoring.probes.customer-edge.source_address 203.0.113.1: EOS sends from an interface, and no port or interface in that VRF has this address. Write the address of an interface.",
    ]);
});

test("EOS always reads the optics, thus Circuit rejects only a config that sets them to off", () => {
    expect(EosMonitoring.lines(withMonitoring({ transceivers: true }))).toEqual([QUIET]);
    expect(EosMonitoring.refused(withMonitoring({ transceivers: true }))).toEqual([]);
    expect(EosMonitoring.refused(withMonitoring({ transceivers: false }))).toEqual([
        "monitoring.transceivers false: EOS always reads the temperature, power, and voltage of each optic. Remove it.",
    ]);
});

test("Circuit rejects the system keys that EOS has no command for, such as SYN cookies, alarms, and log files", () => {
    const servers = Array.from({ length: 17 }, (_, index) => `192.0.2.${index + 1}` as const);
    const rejected = withSystem({
        dns: { servers },
        ip_stack: { syn_cookies: true },
        alarms: { fanFailure: { severity: "major" } },
        logging: { local: { level: "info", files: 5, lines_per_file: 10_000 } },
    });
    expect(EosMonitoring.refused(rejected)).toEqual([
        "system.dns.servers: EOS accepts a maximum of 16 name servers. Remove some.",
        "system.logging.local.files: EOS keeps one log buffer in memory, with its size in messages. It does not rotate files. Remove it.",
        "system.logging.local.lines_per_file: EOS keeps one log buffer in memory, with its size in messages. It does not rotate files. Remove it.",
        "system.ip_stack.syn_cookies: EOS has no command for SYN cookies. Remove it.",
        "system.alarms.fanFailure: EOS has no command to change the severity of an alarm. Remove it.",
    ]);
});

function shapeAt(pattern: string): Shape | undefined {
    let shape: Shape | undefined = DEVICE;
    for (const step of pattern.replaceAll("[]", ".[]").split(".")) {
        if (shape === undefined || shape === 0) return undefined;
        const items: [string, Shape][] = Object.entries(shape);
        shape = step === "[]" ? (Array.isArray(shape) ? items[0]?.[1] : undefined) : items.find(([key]) => key === step)?.[1];
    }

    return shape;
}

test("each key that EosMonitoring renders is a key of the language", () => {
    const unknown = EosMonitoring.RENDERED.filter((pattern) => shapeAt(pattern) === undefined);
    expect(unknown).toEqual([]);
});
