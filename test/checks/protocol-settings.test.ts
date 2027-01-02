import { expect, test } from "bun:test";
import { Checks } from "../../src/checks";
import type { Device } from "../../src/model";

type Settings = Record<string, unknown>;
type Case = { setting: string; written: Settings; findings: string[] };

const router: Settings = {
    name: "pe-01",
    site: "lab",
    platform: "routeros",
    model: "CCR2216-1G-12XS-2XQ",
    connection: { host: "192.0.2.1", user: "admin" },
};

const findingsOf = (written: Settings) => Checks.run([{ ...router, ...written } as Device], undefined).map((finding) => finding.message);

const vlans = { lan: { id: 10 }, shared: { id: 20 }, alone: { id: 21, private_vlan: { primary: "shared", type: "isolated" } } };
const lo = { addresses: ["10.255.0.1/32"] };
const link = { addresses: ["10.0.12.1/30"] };
const interfaces = { ethernet: { "sfp-1": link }, loopback: { lo } };
const ldp = { lsr_id: "10.255.0.1", interfaces: ["sfp-1"] };

const ospf = (settings: Settings, more: Settings = {}): Settings => ({
    interfaces: { ...interfaces, ...more },
    routing: { router_id: "10.255.0.1", ospf: settings },
});
const mpls = (settings: Settings, more: Settings = {}, area: Settings = {}, igp: Settings = {}): Settings => ({
    switching: { vlans },
    interfaces: { ...interfaces, ...more },
    routing: {
        ospf: { areas: { "0.0.0.0": { interfaces: { lo: { passive: true }, "sfp-1": {} }, ...area } }, ...igp },
        mpls: { ldp, ...settings },
    },
});
const pseudowire = (settings: Settings): Settings => mpls({}, { pseudowire: { hall: { peer: "10.255.0.2", pw_id: 1, ...settings } } });
const rsvp = (settings: Settings, more: Settings = {}, igp: Settings = {}): Settings =>
    mpls({ rsvp_te: { interfaces: { "sfp-1": { bandwidth: "10G" } }, ...settings } }, more, { traffic_engineering: true }, igp);
const tunnel = (settings: Settings): Settings => rsvp({ tunnels: { far: { destination: "10.255.0.2", ...settings } } });

const algorithms = {
    ike: { encryption: "aes-256-gcm", prf: "hmac-sha2-256", dh_group: 19 },
    esp: { encryption: "aes-256-gcm", pfs_group: 19 },
};
const ipsec = (settings: Settings): Settings => ({
    firewall: {
        ipsec: {
            branch: {
                local_address: "192.0.2.1",
                remote_address: "198.51.100.1",
                traffic_selectors: [{ local_prefix: "10.1.0.0/16", remote_prefix: "10.2.0.0/16" }],
                ...algorithms,
                ...settings,
            },
        },
    },
});
const access = (settings: Settings): Settings => ({
    local_address: "192.0.2.1",
    pool: ["203.0.113.10", "203.0.113.20"],
    certificate: "vpn",
    radius: [{ address: "192.0.2.9", secret_key: { secret: "RADIUS" } }],
    traffic_selectors: [{ local_prefix: "198.51.100.0/24" }],
    ...algorithms,
    ...settings,
});
const remoteAccess = (servers: Settings): Settings => ({ services: { ipsec_remote_access: servers } });

const evpn = (segment: Settings, neighbor: Settings = {}): Settings => ({
    switching: { vlans },
    interfaces: {
        ...interfaces,
        vxlan: {
            hall: {
                vni: 100,
                local_address: "10.255.0.1",
                evpn: { route_distinguisher: "10.255.0.1:100", route_targets: { import: ["64500:100"], export: ["64500:100"] } },
                ...segment,
            },
        },
    },
    routing: {
        bgp: {
            asn: 64500,
            neighbors: {
                far: {
                    address: "10.255.0.2",
                    remote_as: 64500,
                    local_address: "10.255.0.1",
                    address_families: ["l2vpn-evpn"],
                    ...neighbor,
                },
            },
        },
    },
});

const qos = (settings: Settings, port: Settings = {}): Settings => ({
    interfaces: { ethernet: { "sfp-1": port } },
    qos: { classes: { voice: { dscp: ["ef"] }, rest: { dscp: ["af11"] } }, default_class: "rest", ...settings },
});
const strict = { class: "voice", priority: "strict", max: "2G" };

const cases: Case[] = [
    {
        setting: "far end of a pseudowire",
        written: pseudowire({ peer: "pe-02", access_vlan: "lan" }),
        findings: ["interfaces.pseudowire.hall.peer pe-02 is not an IPv4 address. Write the LSR ID of the far PE, such as 192.0.2.2."],
    },
    {
        setting: "trunk of a pseudowire",
        written: pseudowire({ trunk_vlans: ["alone"] }),
        findings: [
            "interfaces.pseudowire.hall.trunk_vlans alone is a secondary VLAN, but only access ports can be in a secondary VLAN. Write its primary VLAN.",
        ],
    },
    {
        setting: "QinQ VLAN of a pseudowire",
        written: pseudowire({ qinq_vlan: "alone" }),
        findings: ["interfaces.pseudowire.hall.qinq_vlan alone is in a private VLAN. Give the QinQ pseudowire a different VLAN."],
    },
    {
        setting: "QinQ VLAN of a port",
        written: { switching: { vlans }, interfaces: { ethernet: { "sfp-1": { qinq_vlan: "alone" } } } },
        findings: ["interfaces.ethernet.sfp-1.qinq_vlan alone is in a private VLAN. Give the QinQ port a different VLAN."],
    },
    {
        setting: "OSPF area ID",
        written: ospf({ areas: { backbone: { interfaces: {} } } }),
        findings: ["routing.ospf.areas 'backbone' is not a dotted area ID, such as 0.0.0.1."],
    },
    {
        setting: "default route of a stub area",
        written: ospf({ areas: { "0.0.0.0": { interfaces: { lo: {} } }, "0.0.0.1": { type: "stub", interfaces: { "sfp-1": {} } } } }),
        findings: [
            "routing.ospf.areas.0.0.0.1 is a stub area without stub_default_cost, and this device is its border router. RouterOS and Junos then announce no default route into the area. Other platforms announce one, with different costs. Write stub_default_cost, such as 10.",
        ],
    },
    {
        setting: "OSPF range",
        written: ospf({
            areas: { "0.0.0.0": { interfaces: { lo: {} } }, "0.0.0.1": { ranges: [{ prefix: "office" }], interfaces: { "sfp-1": {} } } },
        }),
        findings: ["routing.ospf.areas.0.0.0.1.ranges[0].prefix: 'office' is not an address with a length, such as 10.1.0.0/16."],
    },
    {
        setting: "area of an OSPF virtual link",
        written: ospf({
            areas: {
                "0.0.0.0": { interfaces: { lo: {} }, virtual_links: [{ router_id: "10.255.0.9", transit_area_id: "0.0.0.1" }] },
                "0.0.0.1": { type: "nssa", interfaces: { "sfp-1": {} } },
            },
        }),
        findings: [
            "routing.ospf.areas.0.0.0.0.virtual_links[0].transit_area_id 0.0.0.1 is an NSSA, but this type of area cannot have a virtual link (RFC 2328, RFC 3101). Write an area that has no type.",
        ],
    },
    {
        setting: "OSPF interface",
        written: ospf(
            { vrf: "red", areas: { "0.0.0.0": { interfaces: { "sfp-1": { hello_interval: 0, dead_interval: 40 } } } } },
            { ethernet: { "sfp-1": { ...link, vrf: "blue" } } }
        ),
        findings: [
            'routing.ospf.areas.0.0.0.0.interfaces.sfp-1: sfp-1 is in VRF blue, but OSPF is in VRF red. Write vrf: "red" on sfp-1, or remove sfp-1 from the area.',
            "routing.ospf.areas.0.0.0.0.interfaces.sfp-1.hello_interval 0 is not an integer from 1 to 65535, in seconds.",
        ],
    },
    {
        setting: "address of the LSR ID",
        written: mpls({ ldp: { ...ldp, lsr_id: "10.255.0.9" } }, { loopback: {} }),
        findings: [
            "routing.mpls.ldp.lsr_id 10.255.0.9 is not an address of a loopback, but LDP uses it for its sessions. Add a loopback with 10.255.0.9/32 to interfaces.loopback.",
        ],
    },
    {
        setting: "VRF of the LSR ID",
        written: mpls({}, { loopback: { lo: { ...lo, vrf: "red" } } }),
        findings: [
            "routing.mpls.ldp.lsr_id 10.255.0.1 is on loopback lo, which is in VRF red, but MPLS runs in the main routing table. Write the address of a loopback in the main routing table.",
        ],
    },
    {
        setting: "VRF of traffic engineering",
        written: rsvp({}, {}, { vrf: "red" }),
        findings: ["routing.ospf.areas.0.0.0.0.traffic_engineering is in VRF red, but MPLS runs in the main routing table. Remove it."],
    },
    {
        setting: "list of RSVP-TE interfaces",
        written: rsvp({ interfaces: {} }),
        findings: ["routing.mpls.rsvp_te.interfaces is empty. Write the links to other routers."],
    },
    {
        setting: "address of an RSVP-TE interface",
        written: rsvp({}, { ethernet: { "sfp-1": { addresses: ["2001:db8::1/64"] } } }),
        findings: [
            "routing.mpls.rsvp_te.interfaces.sfp-1 has no IPv4 address, but RSVP-TE must have one. Give the interface an IPv4 address, or remove it.",
        ],
    },
    {
        setting: "destination of a tunnel",
        written: tunnel({ destination: "pe-02", cspf: true }),
        findings: [
            "routing.mpls.rsvp_te.tunnels.far.destination pe-02 is not an IPv4 address. Write the LSR ID of the router at the end of the tunnel, such as 192.0.2.2.",
        ],
    },
    {
        setting: "path of a tunnel",
        written: tunnel({ explicit_path: [{ address: "p-01", hop_type: "near" }] }),
        findings: [
            "routing.mpls.rsvp_te.tunnels.far.explicit_path[0].address p-01 is not an IPv4 address. Write an address of the router at this hop.",
            'routing.mpls.rsvp_te.tunnels.far.explicit_path[0].hop_type "near" is not "strict" or "loose".',
        ],
    },
    {
        setting: "priority of a tunnel",
        written: tunnel({ cspf: true, hold_priority: 3 }),
        findings: ["routing.mpls.rsvp_te.tunnels.far has hold_priority without setup_priority. Write the two priorities."],
    },
    {
        setting: "authentication of an IPsec tunnel",
        written: ipsec({ ca_certificate: "ca" }),
        findings: [
            "firewall.ipsec.branch.ca_certificate is set without certificate. Write certificate, which is the certificate of this end, with its private key.",
        ],
    },
    {
        setting: "traffic selector",
        written: ipsec({
            pre_shared_key: { secret: "PSK" },
            traffic_selectors: [{ local_prefix: "office", remote_prefix: "10.2.0.0/16" }],
        }),
        findings: ["firewall.ipsec.branch.traffic_selectors[0].local_prefix: 'office' is not a prefix with its length."],
    },
    {
        setting: "address of a remote access",
        written: remoteAccess({ staff: access({ local_address: "office" }) }),
        findings: ["services.ipsec_remote_access.staff.local_address: 'office' is not an address."],
    },
    {
        setting: "pool of a remote access",
        written: remoteAccess({ staff: access({}), guests: access({ pool: ["203.0.113.15", "203.0.113.30"] }) }),
        findings: [
            "services.ipsec_remote_access.guests.pool has some of the addresses of services.ipsec_remote_access.staff.pool. Give each a different pool.",
        ],
    },
    {
        setting: "selector of a remote access",
        written: remoteAccess({
            staff: access({ traffic_selectors: [{ local_prefix: "198.51.100.0/24" }, { local_prefix: "198.51.100.0/25" }] }),
        }),
        findings: [
            "services.ipsec_remote_access.staff.traffic_selectors[1].local_prefix 198.51.100.0/25 is part of a previous selector. Remove it.",
        ],
    },
    {
        setting: "subscriber prefix of a NAT pool",
        written: {
            firewall: {
                nat: {
                    source: [
                        {
                            description: "Subscribers",
                            if: { src: "2001:db8::/64" },
                            to_pool: "203.0.113.0/24",
                            port_allocation: "deterministic",
                            port_set_size: 512,
                        },
                    ],
                },
            },
        },
        findings: ["firewall.nat.source, to_pool 203.0.113.0/24 (Subscribers): if.src 2001:db8::/64 is not an IPv4 prefix."],
    },
    {
        setting: "VLAN of an EVPN segment",
        written: evpn({}),
        findings: [
            "interfaces.vxlan.hall.evpn is set without access_vlan, but an EVPN segment is a port of a VLAN. Write access_vlan, with a VLAN from switching.vlans.",
        ],
    },
    {
        setting: "VRF of an EVPN session",
        written: evpn({ access_vlan: "lan" }, { vrf: "red" }),
        findings: [
            "routing.bgp.neighbors.far has l2vpn-evpn, but it is in VRF red. VTEPs exchange EVPN routes in the main routing table. Remove vrf.",
        ],
    },
    {
        setting: "table of an EVPN session",
        written: evpn({ access_vlan: "lan" }, { routing_table: "blue" }),
        findings: [
            "routing.bgp.neighbors.far has l2vpn-evpn, but it is in table blue. VTEPs exchange EVPN routes in the main routing table. Remove routing_table.",
        ],
    },
    {
        setting: "source of an EVPN session",
        written: evpn({ access_vlan: "lan" }, { local_address: "10.0.12.1" }),
        findings: [
            'routing.bgp.neighbors.far has l2vpn-evpn, but its local_address is 10.0.12.1. The far VTEPs send the frames of the segments to that address. Write local_address: "10.255.0.1", which is the address of the segments.',
        ],
    },
    {
        setting: "trust setting",
        written: qos({}, { qos_trust: "dscp" }),
        findings: ['interfaces.ethernet.sfp-1.qos_trust "dscp" is not a list. Write ["dscp"], ["pcp"], or ["dscp", "pcp"].'],
    },
    {
        setting: "list of trusted marks",
        written: qos({}, { qos_trust: ["dscp", "dscp", "tos"] }),
        findings: [
            'interfaces.ethernet.sfp-1.qos_trust: "tos" is not "dscp" or "pcp".',
            "interfaces.ethernet.sfp-1.qos_trust has a mark two times. Remove one of them.",
        ],
    },
    {
        setting: "scheduler without classes",
        written: { qos: { schedulers: { uplink: { rate: "1G", queues: [] } } } },
        findings: [
            "qos.schedulers is set without qos.classes. Write qos.classes, which gives the classes of the queues.",
            "qos.schedulers.uplink.queues is empty. Write one queue for each class.",
        ],
    },
    {
        setting: "class",
        written: qos({ classes: { voice: { dscp: ["ef"], pcp: [] }, rest: { dscp: ["zz9"] } } }),
        findings: [
            "qos.classes.voice.pcp has no PCP. Write a minimum of one, such as [5], or remove pcp.",
            'qos.classes.rest.dscp "zz9" is not a DSCP name. The names are cs0, cs1, cs2, cs3, cs4, cs5, cs6, cs7, af11, af12, af13, af21, af22, af23, af31, af32, af33, af41, af42, af43, ef, voice-admit, le, nqb.',
        ],
    },
    {
        setting: "queue",
        written: qos({
            schedulers: {
                uplink: {
                    rate: "1G",
                    queues: [
                        { ...strict, share: 5 },
                        { class: "rest", share: 100, red: 5, depth_packets: 100 },
                    ],
                },
            },
        }),
        findings: [
            "qos.schedulers.uplink.queues[0] has priority and share, but a strict queue has no share. Remove one of them.",
            "qos.schedulers.uplink.queues[0].max 2G is more than the rate of the scheduler, 1G. Write 1G or less.",
            "qos.schedulers.uplink.queues[1].red 5 is not a RED profile. Write it as { min_threshold_percent: 20, max_threshold_percent: 80 }.",
        ],
    },
    {
        setting: "scheduler with a rate limit",
        written: qos({ schedulers: { uplink: { rate: "1G", queues: [] } } }, { scheduler: "uplink", rate_limit: { output: "1G" } }),
        findings: [
            "interfaces.ethernet.sfp-1.scheduler is set with rate_limit.output, but each of them limits the output. Write rate in the scheduler, and remove rate_limit.output.",
        ],
    },
    {
        setting: "scheduler on the member of a LAG",
        written: qos({ schedulers: { uplink: { rate: "1G", queues: [] } } }, { scheduler: "uplink", in_lag: "core" }),
        findings: ["interfaces.ethernet.sfp-1.scheduler is on a member of core. Write it on the LAG."],
    },
    {
        setting: "neighbor of an OSPF interface",
        written: ospf({ areas: { "0.0.0.0": { interfaces: { "sfp-1": { network: "non-broadcast", neighbors: ["r2"] } } } } }),
        findings: ["routing.ospf.areas.0.0.0.0.interfaces.sfp-1.neighbors[0]: 'r2' is not an IPv4 address."],
    },
    {
        setting: "VRF of a session for VPN routes",
        written: {
            routing: {
                mpls: { ldp },
                bgp: {
                    asn: 64500,
                    neighbors: { far: { address: "10.255.0.2", remote_as: 64500, address_families: ["vpnv4"], vrf: "red" } },
                },
            },
        },
        findings: [
            "routing.bgp.neighbors.far has vpnv4, but it is in VRF red. PEs exchange VPN routes in the main routing table. Remove vrf.",
        ],
    },
];

test.each(cases)("an incorrect $setting gives a finding that tells the correction", ({ written, findings }) => {
    expect(findingsOf(written)).toEqual(expect.arrayContaining(findings));
});

test("an incorrect hello interval of OSPF gives its range, and no value for the dead interval", () => {
    const intervals = (settings: Settings) =>
        findingsOf(ospf({ areas: { "0.0.0.0": { interfaces: { "sfp-1": settings } } } })).filter((message) =>
            message.startsWith("routing.ospf")
        );
    const where = "routing.ospf.areas.0.0.0.0.interfaces.sfp-1";

    expect(intervals({ hello_interval: 0 })).toEqual([`${where}.hello_interval 0 is not an integer from 1 to 65535, in seconds.`]);
    expect(intervals({ hello_interval: 0, dead_interval: 0 })).toEqual([
        `${where}.hello_interval 0 is not an integer from 1 to 65535, in seconds.`,
        `${where}.dead_interval 0 is not an integer from 1 to 65535, in seconds.`,
    ]);
});
