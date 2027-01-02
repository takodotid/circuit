import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { Checks } from "../../src/checks";
import { Utils } from "../../src/core/utils";
import type { Device } from "../../src/model";

type Settings = Record<string, unknown>;
type Case = { setting: string; written: Settings; findings: string[] };

const router: Settings = {
    name: "r1",
    site: "lab",
    platform: "routeros",
    model: "CCR2216-1G-12XS-2XQ",
    connection: { host: "192.0.2.1", user: "admin" },
};

const findingsOf = (written: Settings) => Checks.run([{ ...router, ...written } as Device], undefined).map((finding) => finding.message);

const root = Utils.root;
beforeAll(() => {
    Utils.root = join(import.meta.dir, "..", "..");
});
afterAll(() => {
    Utils.root = root;
});

const vlans = { lan: { id: 10 }, guests: { id: 20 } };
const port = (settings: Settings): Settings => ({ switching: { vlans }, interfaces: { ethernet: { "sfp-1": settings } } });
const eoip = (settings: Settings): Settings => ({ local_address: "192.0.2.1", remote_address: "192.0.2.2", ...settings });

const cases: Case[] = [
    { setting: "platform", written: { platform: "none" }, findings: ["Circuit has no adapter for platform none."] },
    {
        setting: "connection",
        written: { connection: { user: "admin" } },
        findings: ["connection has no host and no console, thus Circuit cannot connect to the device. Write one of them."],
    },
    {
        setting: "management VDOM",
        written: { ...port({}), system: { vdoms: { management: { name: "mgmt", interfaces: ["sfp-1"] } } } },
        findings: ["system.vdoms is only for FortiOS. Remove it."],
    },
    {
        setting: "certificate",
        written: { system: { certificates: { web: { certificate_file: "web.pem" } } }, management: { api_tls: { certificate: "web" } } },
        findings: [
            "system.certificates.web: Circuit cannot read certificate_file web.pem. Make sure that the path is correct and starts from the folder of the project.",
            "management.api_tls.certificate web has no private key. Add private_key to system.certificates.web.",
        ],
    },
    {
        setting: "certificate format",
        written: { system: { certificates: { web: { certificate_file: "package.json" } } } },
        findings: ["system.certificates.web: package.json is not a PEM certificate. Write the path of a PEM file."],
    },
    {
        setting: "address",
        written: port({ addresses: ["192.0.2.1"] }),
        findings: ["interfaces.ethernet.sfp-1: '192.0.2.1' is not an address with a length."],
    },
    {
        setting: "VLAN ID",
        written: { switching: { vlans: { lan: { id: 10 }, guests: { id: 10 } } } },
        findings: ["switching.vlans.guests.id 10 is also the ID of lan. Give each VLAN a different ID."],
    },
    {
        setting: "primary VLAN",
        written: { switching: { vlans: { lan: { id: 10, private_vlan: { primary: "office", type: "isolated" } } } } },
        findings: ["switching.vlans.lan.private_vlan.primary office is not in switching.vlans. Add the VLAN there, or correct the name."],
    },
    {
        setting: "VRRP ID",
        written: port({ addresses: ["192.0.2.1/24"], vrrp: [{ id: 256, address: "192.0.2.3" }] }),
        findings: ["interfaces.ethernet.sfp-1 VRRP id 256 is not a number from 1 to 255."],
    },
    {
        setting: "router advertisement",
        written: port({ addresses: ["2001:db8::1/64"], ipv6_ra: { interval: 600, lifetime: 9001, dns_servers: ["192.0.2.53"] } }),
        findings: [
            "interfaces.ethernet.sfp-1.ipv6_ra.lifetime 9001 is not an integer from 0 to 9000.",
            "interfaces.ethernet.sfp-1.ipv6_ra.dns_servers 192.0.2.53 is not an IPv6 address.",
        ],
    },
    {
        setting: "port with an access VLAN and a trunk",
        written: port({ access_vlan: "lan", trunk_vlans: ["guests"] }),
        findings: ["interfaces.ethernet.sfp-1 has access_vlan and trunk_vlans. Remove one of them."],
    },
    {
        setting: "native VLAN",
        written: port({ access_vlan: "lan", native_vlan: "guests" }),
        findings: ["interfaces.ethernet.sfp-1 has native_vlan, but it is not a trunk. Add trunk_vlans, or remove native_vlan."],
    },
    {
        setting: "port with a VLAN and an address",
        written: port({ access_vlan: "lan", addresses: ["192.0.2.1/24"] }),
        findings: ["interfaces.ethernet.sfp-1 has VLANs and addresses. Remove the VLANs, or remove the addresses."],
    },
    {
        setting: "member port of a LAG",
        written: port({ access_vlan: "lan", in_lag: "uplink" }),
        findings: ["interfaces.ethernet.sfp-1.in_lag is uplink, but the port also has VLANs or addresses. Write them on the LAG."],
    },
    {
        setting: "list of hosts on a trunk",
        written: port({ trunk_vlans: ["lan"], bound_to: [{ mac: "02:00:00:00:00:01", addresses: ["printer"] }] }),
        findings: [
            "interfaces.ethernet.sfp-1.bound_to is on a port that is not an access port. Write access_vlan, or remove bound_to.",
            "interfaces.ethernet.sfp-1.bound_to[0].addresses: 'printer' is not an address or a prefix.",
        ],
    },
    {
        setting: "interface name",
        written: { switching: { vlans }, interfaces: { ethernet: { "sfp-1": {} }, vlan_interface: { "sfp-1": { vlan: "lan" } } } },
        findings: ["interfaces.vlan_interface.sfp-1 has the name of a port. Write a different name."],
    },
    {
        setting: "shaping rate and proxy ARP address",
        written: {
            switching: { vlans },
            interfaces: {
                vlan_interface: { lan: { vlan: "lan", addresses: ["192.0.2.1/24"], shaping: { mbps: 0 }, proxy_arp: ["198.51.100.1"] } },
            },
        },
        findings: [
            "interfaces.vlan_interface.lan.shaping.mbps 0 is not more than 0.",
            "interfaces.vlan_interface.lan.proxy_arp 198.51.100.1 is not in a subnet of this interface, thus no host sends an ARP request for it. Write an address of one of its subnets.",
        ],
    },
    {
        setting: "EoIP tunnel ID",
        written: {
            interfaces: {
                eoip: {
                    long: eoip({ tunnel_id: 70_000 }),
                    first: eoip({ tunnel_id: 7 }),
                    second: eoip({ tunnel_id: 7, remote_address: "192.0.2.3" }),
                },
            },
        },
        findings: [
            "interfaces.eoip.long.tunnel_id 70000 is not an integer from 0 to 65535.",
            "interfaces.eoip.first.tunnel_id 7 is also the ID of interfaces.eoip.second. Give each tunnel a different ID.",
        ],
    },
    {
        setting: "LAG without members",
        written: { interfaces: { lag: { uplink: { mode: "lacp" } } } },
        findings: ['interfaces.lag.uplink has no members. Write in_lag: "uplink" on the ports of the LAG, or remove it.'],
    },
    {
        setting: "LAG of EoIP tunnels",
        written: {
            interfaces: {
                eoip: { far: eoip({ tunnel_id: 1, in_lag: "uplink" }) },
                lag: { uplink: { mode: "lacp", link_check: { arp_targets: [], interval_ms: 0 } } },
            },
        },
        findings: [
            'interfaces.lag.uplink has EoIP members, but its mode is not round_robin. Write mode: "round_robin".',
            "interfaces.lag.uplink.link_check.arp_targets is empty. Write a minimum of one address.",
            "interfaces.lag.uplink.link_check.interval_ms 0 is not an integer of 1 or more.",
        ],
    },
    {
        setting: "bridge",
        written: {
            switching: { vlans },
            interfaces: {
                vlan_interface: { lan: { vlan: "lan", addresses: ["192.0.2.1/24"] } },
                bridge: { inside: { member_interfaces: ["lan"] }, outside: { member_interfaces: ["lan"] } },
            },
        },
        findings: [
            "interfaces.bridge.inside has less than two member_interfaces. Write two or more.",
            "interfaces.bridge.inside: member lan has an address. Remove the address, or remove the member.",
            "interfaces.bridge.inside: member lan is also in interfaces.bridge.outside. Remove it from one of the two.",
        ],
    },
    {
        setting: "WireGuard peer",
        written: {
            interfaces: {
                wireguard: {
                    wg: {
                        private_key: { secret: "WG" },
                        peers: [{ name: "laptop", public_key: "key", allowed_addresses: ["198.51.100.1"] }],
                    },
                },
            },
        },
        findings: ["interfaces.wireguard.wg peer laptop: '198.51.100.1' is not an address with a length."],
    },
    {
        setting: "static route",
        written: { routing: { static_routes: [{ prefix: "198.51.100.0/24" }] } },
        findings: ["routing.static_routes 198.51.100.0/24 has no next_hop, interface, or blackhole. Write one of them."],
    },
    {
        setting: "BGP neighbor",
        written: { routing: { bgp: { asn: 64500, neighbors: { far: { address: "192.0.2.2" } } } } },
        findings: ["routing.bgp.neighbors.far has no remote_as. Write the AS of the neighbor, there or in its neighbor group."],
    },
    {
        setting: "flood limit",
        written: {
            firewall: { flood_limits: [{ limits: {} }, { limits: { tcp_syn: { per_second: 0, then: "drop", block_source_minutes: 0 } } }] },
        },
        findings: [
            "firewall.flood_limits[0].limits is empty. Write a limit, or remove the rule.",
            "firewall.flood_limits[1].limits.tcp_syn: 0 is not an integer of 1 or more.",
            "firewall.flood_limits[1].limits.tcp_syn.block_source_minutes 0 is not an integer of 1 or more.",
        ],
    },
    {
        setting: "DHCPv6 server",
        written: {
            ...port({ addresses: ["192.0.2.1/24"] }),
            services: {
                dhcpv6_server: {
                    lan: {
                        interface: "sfp-1",
                        pool: ["first", "2001:db8::2"],
                        lease_time: 0,
                        prefix_delegation: { pool: "2001:db8:100::1/48", prefix_length: 56 },
                    },
                },
            },
        },
        findings: [
            "services.dhcpv6_server.lan: 'first' is not an IPv6 address, such as 2001:db8:100:20::1000.",
            "services.dhcpv6_server.lan.prefix_delegation.pool 2001:db8:100::1/48 has bits after its length. Write 2001:db8:100::/48.",
            "services.dhcpv6_server.lan.lease_time 0 is not an integer of 1 or more, in seconds.",
            "services.dhcpv6_server.lan: interfaces.ethernet.sfp-1 sends no router advertisements, thus hosts have no gateway and do not use the server. Write ipv6_ra: { managed: true } on the interface.",
        ],
    },
    {
        setting: "PPPoE server",
        written: {
            services: {
                pppoe_server: {
                    olt: { interfaces: [], local_address: "192.0.2.1", pool: ["192.0.2.2", "192.0.2.9"], mtu: 1492, radius: [] },
                },
            },
        },
        findings: [
            "services.pppoe_server.olt.interfaces is empty. Write the ports or the interfaces that connect to the subscribers.",
            "services.pppoe_server.olt.radius is empty. Write the RADIUS servers that authenticate the subscribers.",
        ],
    },
    {
        setting: "PPPoE client",
        written: {
            interfaces: {
                ethernet: { "sfp-1": {} },
                pppoe_client: { wan: { interface: "sfp-1", user: "", prefix_delegation: { interfaces: {} } } },
            },
        },
        findings: [
            "interfaces.pppoe_client.wan.user is empty. Write the user name that the provider gave you.",
            'interfaces.pppoe_client.wan.prefix_delegation.interfaces is empty. Write the interfaces that get a /64 of the prefix, such as { home: "::1" }.',
        ],
    },
    {
        setting: "SSH key",
        written: { system: { users: { admin: { role: "admin", ssh_keys: ["-----BEGIN OPENSSH PRIVATE KEY-----"] } } } },
        findings: ["system.users.admin.ssh_keys[0] is a private key. Write the public key, which is the line in the .pub file."],
    },
    {
        setting: "certificate of a syslog server",
        written: {
            system: { certificates: { logs: { certificate_file: "web.pem", private_key: { secret: "KEY" } } } },
            monitoring: { syslog: [{ address: "192.0.2.5", transport_security: { ca_certificate: "logs" } }] },
        },
        findings: [
            "monitoring.syslog[0].transport_security.ca_certificate logs has a private key, but the device only trusts this certificate. Remove private_key, or write the certificate of the CA.",
        ],
    },
    {
        setting: "name and route of a management VDOM",
        written: {
            platform: "fortios",
            model: "FG-3700D",
            interfaces: { ethernet: { "sfp-1": {}, "sfp-2": {} } },
            system: {
                vdoms: {
                    management: {
                        name: "root",
                        interfaces: ["sfp-1"],
                        static_routes: [{ prefix: "0.0.0.0/0", next_hop: "192.0.2.254", interface: "sfp-2" }],
                    },
                },
            },
        },
        findings: [
            "system.vdoms.management.name is root, which is the VDOM of all other settings. Write a different name.",
            "system.vdoms.management.static_routes 0.0.0.0/0 uses sfp-2, which is not in the VDOM. Add it to system.vdoms.management.interfaces, or use a different interface.",
        ],
    },
    {
        setting: "range of a VLAN ID",
        written: { switching: { vlans: { lan: { id: 4095 } } } },
        findings: ["switching.vlans.lan.id 4095 is not an integer from 1 to 4094."],
    },
    {
        setting: "lifetime of an advertised prefix",
        written: port({
            addresses: ["2001:db8::1/64"],
            ipv6_ra: { prefixes: [{ prefix: "2001:db8::/64", valid_lifetime: -1 }] },
        }),
        findings: ["interfaces.ethernet.sfp-1.ipv6_ra.prefixes[0].valid_lifetime -1 is not an integer from 0 to 4294967295."],
    },
    {
        setting: "trusted port without a VLAN",
        written: { switching: { vlans, dhcp_snooping: true }, interfaces: { ethernet: { "sfp-1": { dhcp_trusted: true } } } },
        findings: ["interfaces.ethernet.sfp-1.dhcp_trusted is on a port that has no VLAN. Remove it, or add the VLAN of the port."],
    },
    {
        setting: "local address of a BGP neighbor",
        written: {
            routing: { bgp: { asn: 64500, neighbors: { far: { address: "192.0.2.2", remote_as: 64500, local_address: "2001:db8::1" } } } },
        },
        findings: [
            "routing.bgp.neighbors.far has a local_address and an address of different families. Write two IPv4 addresses or two IPv6 addresses.",
        ],
    },
    {
        setting: "BGP aggregate",
        written: { routing: { bgp: { asn: 64500, aggregates: [{ prefix: "office" }] } } },
        findings: ["routing.bgp.aggregates: 'office' is not an address with a length."],
    },
    {
        setting: "sequence of policy calls",
        written: { routing: { policies: { first: [{ call: "second" }], second: [{ call: "first" }] } } },
        findings: ["routing.policies: first -> second -> first is a loop, because the policy calls itself. Remove one of the calls."],
    },
    {
        setting: "TCP MSS",
        written: { firewall: { tcp_mss: [{ mss: 535 }] } },
        findings: ['firewall.tcp_mss[0].mss 535 is not "path_mtu" or an integer from 536 to 65495.'],
    },
    {
        setting: "pair of addresses in an ACL rule",
        written: {
            switching: {
                acls: { guests: [{ description: "Web", if: { src: "192.0.2.0/24", dst: "2001:db8::/32" }, then: "accept" }] },
            },
        },
        findings: [
            "switching.acls.guests (Web): src and dst are of different families, thus no packet can match the rule. Write two IPv4 prefixes or two IPv6 prefixes.",
        ],
    },
    {
        setting: "pool of a DHCPv6 server",
        written: {
            ...port({ addresses: ["2001:db8::1/64"], ipv6_ra: { managed: true } }),
            services: { dhcpv6_server: { lan: { interface: "sfp-1", pool: ["2001:db8::20", "2001:db8::10"] } } },
        },
        findings: [
            "services.dhcpv6_server.lan.pool has the first address 2001:db8::20, which is after the last address 2001:db8::10. Write the lower address first.",
        ],
    },
    {
        setting: "interface of a DHCPv6 server",
        written: {
            ...port({ addresses: ["192.0.2.1/24"] }),
            services: { dhcpv6_server: { lan: { interface: "sfp-1", pool: ["2001:db8::10", "2001:db8::20"] } } },
        },
        findings: ["services.dhcpv6_server.lan.pool: sfp-1 has no IPv6 address. Give it an address in the network that contains the pool."],
    },
    {
        setting: "delegated prefix",
        written: {
            services: { dhcpv6_server: { lan: { interface: "sfp-1", prefix_delegation: { pool: "192.0.2.0/24", prefix_length: 56 } } } },
        },
        findings: [
            "services.dhcpv6_server.lan.prefix_delegation.pool '192.0.2.0/24' is not an IPv6 prefix, such as 2001:db8:100:8000::/49.",
        ],
    },
    {
        setting: "prefix for the sessions of a PPPoE server",
        written: {
            services: {
                pppoe_server: {
                    olt: {
                        interfaces: ["sfp-1"],
                        local_address: "192.0.2.1",
                        pool: ["192.0.2.2", "192.0.2.9"],
                        mtu: 1492,
                        radius: [{ address: "192.0.2.20", secret_key: { secret: "RADIUS" } }],
                        slaac: { pool: "2001:db8:100:1000::1/52" },
                    },
                },
            },
        },
        findings: ["services.pppoe_server.olt.slaac.pool 2001:db8:100:1000::1/52 has bits after its length. Write 2001:db8:100:1000::/52."],
    },
];

test.each(cases)("an incorrect $setting gives an error that tells the correction", ({ written, findings }) => {
    expect(findingsOf(written)).toEqual(expect.arrayContaining(findings));
});
