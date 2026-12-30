import { expect, test } from "bun:test";
import type { Device, EvpnVxlan, IpsecRemoteAccess, Port, Pseudowire, Vlan } from "../../src/model";
import { Platforms } from "../../src/platforms";

const platform = Platforms.get("routeros");
const base: Device = {
    name: "edge-01",
    site: "edge",
    platform: "routeros",
    model: "CCR2216-1G-12XS-2XQ",
    connection: { host: "192.0.2.1", user: "operator" },
    system: {
        users: { operator: { role: "admin", password: { secret: "OPERATOR_PASSWORD" } } },
        certificates: {
            web: { certificate_file: "web.pem", private_key: { secret: "WEB_KEY" } },
            "staff-ca": { certificate_file: "staff-ca.pem" },
        },
    },
    management: { ssh: {} },
    interfaces: { ethernet: { "25g-1": { addresses: ["203.0.113.2/24"] } } },
    routing: { vrfs: { guests: {} } },
};
const vlans: Record<string, Vlan> = { servers: { id: 10 }, guests: { id: 20 } };
const isolated: Record<string, Vlan> = { servers: { id: 10, private_vlan: { type: "isolated", primary: "guests" } }, guests: { id: 20 } };

const refused = (change: Partial<Device>): string[] => {
    const before = new Set(platform.unsupported(base));
    return platform
        .unsupported({ ...base, ...change })
        .filter((message) => !before.has(message))
        .map((message) => message.split(": ")[0]!);
};

const port = (settings: Port): Partial<Device> => ({ interfaces: { ethernet: { "25g-3": settings } } });

const VPLS: Vlan["vpls"] = { route_distinguisher: "64500:10", route_targets: { import: ["64500:10"], export: ["64500:10"] }, site_id: 1 };
const PSEUDOWIRE: Pseudowire = { peer: "10.255.0.2", pw_id: 10, access_vlan: "servers" };

const SEGMENT: EvpnVxlan = {
    vni: 10010,
    local_address: "10.255.0.1",
    access_vlan: "servers",
    evpn: { route_distinguisher: "10.255.0.1:10", route_targets: { import: ["64500:10010"], export: ["64500:10010"] } },
};

const ACCESS: IpsecRemoteAccess = {
    local_address: "203.0.113.2",
    pool: ["203.0.113.130", "203.0.113.140"],
    traffic_selectors: [{ local_prefix: "198.51.100.64/26" }],
    certificate: "web",
    ca_certificate: "staff-ca",
    ike: { encryption: "aes-256-cbc", integrity: "hmac-sha2-256-128", prf: "hmac-sha2-256", dh_group: 14, lifetime: 28800 },
    esp: { encryption: "aes-256-cbc", integrity: "hmac-sha2-256-128", lifetime: 3600 },
};

const DHCP = { interface: "25g-3", network: "192.0.2.0/24", gateway: "192.0.2.1", pool: ["192.0.2.10", "192.0.2.20"] } as const;

const GAPS: Readonly<Record<string, readonly [change: Partial<Device>, keys: readonly string[]]>> = {
    "a setting for malformed packets": [{ firewall: { malformed: "drop" } }, ["firewall.malformed"]],
    "flood limits": [{ firewall: { flood_limits: [{ limits: { udp: { pps: 1000, then: "drop" } } }] } }, ["firewall.flood_limits"]],
    "a limit on the packets to its CPU": [
        { system: { ...base.system, cpu_protection: { icmp: { pps: 100 } } } },
        ["system.cpu_protection"],
    ],
    "a bridge of VLAN interfaces": [
        { interfaces: { bridge: { lan: { member_interfaces: ["servers", "guests"] } } } },
        ["interfaces.bridge.lan"],
    ],
    "a speed that the port does not have": [port({ speed: "100m" }), ["interfaces.ethernet.25g-3.speed 100m"]],
    "storm control in packets for each second": [
        port({ storm_control: { broadcast: { pps: 1000 } } }),
        ["interfaces.ethernet.25g-3.storm_control in pps"],
    ],
    "a different percentage of storm control for each type of traffic": [
        port({ storm_control: { broadcast: { percent: 1 }, multicast: { percent: 5 } } }),
        ["interfaces.ethernet.25g-3.storm_control with different percentages"],
    ],
    "hardware offload on a port": [port({ hardware_offload: false }), ["interfaces.ethernet.25g-3.hardware_offload"]],
    "storm control and spanning tree on a LAG": [
        { interfaces: { lag: { uplink: { storm_control: { broadcast: { percent: 1 } }, stp: { edge: true } } } } },
        ["interfaces.lag.uplink.storm_control", "interfaces.lag.uplink.stp"],
    ],
    "IPv4 and IPv6 routes in one BGP session": [
        {
            routing: {
                bgp: { asn: 64500, neighbors: { peer: { address: "198.51.100.1", remote_as: 64511, address_families: ["ipv4", "ipv6"] } } },
            },
        },
        ["routing.bgp.neighbors.peer.address_families"],
    ],
    "a privileged mode, FTP in a VRF, and limits on SSH logins": [
        { management: { ssh: { auth_retries: 3 }, ftp: { vrf: "guests" }, privilege_password: { secret: "ENABLE_PASSWORD" } } },
        ["management.privilege_password", "management.ftp.vrf", "management.ssh.auth_timeout and auth_retries"],
    ],
    "a router that does not monitor its transceivers": [{ monitoring: { transceivers: false } }, ["monitoring.transceivers false"]],
    "EVPN for a private VLAN": [
        { switching: { vlans: isolated }, interfaces: { vxlan: { servers: SEGMENT } } },
        ["interfaces.vxlan.servers.access_vlan servers"],
    ],
    "EVPN and a pseudowire on a bridge with the TPID 0x88a8": [
        {
            switching: { vlans },
            interfaces: {
                ethernet: { "25g-3": { access_vlan: "guests", tpid: "0x88a8", ethertypes: ["ipv4"] } },
                vxlan: { servers: SEGMENT },
                pseudowire: { site: { ...PSEUDOWIRE, access_vlan: "guests" } },
            },
        },
        ["interfaces.pseudowire.site", "interfaces.ethernet.25g-3.ethertypes", "interfaces.vxlan.servers"],
    ],
    "a pseudowire in a private VLAN": [
        { switching: { vlans: isolated }, interfaces: { pseudowire: { site: PSEUDOWIRE } } },
        ["interfaces.pseudowire.site.access_vlan servers"],
    ],
    "a VPLS in a private VLAN": [
        { switching: { vlans: { ...isolated, servers: { ...isolated.servers!, vpls: VPLS } } } },
        ["switching.vlans.servers.vpls"],
    ],
    "a remote access with the name of a DHCP server": [
        { services: { ipsec_remote_access: { staff: ACCESS }, dhcp_server: { staff: DHCP } } },
        ["services.ipsec_remote_access.staff"],
    ],
    "a remote access without a CA, in a project that did not check its types": [
        { services: { ipsec_remote_access: { staff: { ...ACCESS, ca_certificate: undefined } } } } as unknown as Partial<Device>,
        ["services.ipsec_remote_access.staff.ca_certificate is missing"],
    ],
};

for (const [title, [change, keys]] of Object.entries(GAPS))
    test(`RouterOS rejects ${title}`, () => {
        expect(refused(change)).toEqual([...keys]);
    });
