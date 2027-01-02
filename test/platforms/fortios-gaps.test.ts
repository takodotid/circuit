import { expect, test } from "bun:test";
import type { Device } from "../../src/model";
import { FortiOs } from "../../src/platforms/fortios";

const platform = new FortiOs();

const firewall: Device = {
    name: "fw-01",
    site: "lab",
    platform: "fortios",
    model: "FG-3700D",
    connection: { host: "192.0.2.4", user: "netops" },
    system: { users: { netops: { role: "admin", password: { secret: "EXAMPLE_NETOPS_PASSWORD" } } } },
    interfaces: {
        ethernet: {
            "sfp-5": { addresses: ["203.0.113.2/30", "2001:db8:1::2/64"] },
            "sfp-6": { addresses: ["198.51.100.1/24"] },
        },
    },
};

const gapsOf = (change: Partial<Device>) => platform.unsupported({ ...firewall, ...change });
const port = (settings: object): Partial<Device> => ({
    interfaces: { ethernet: { ...firewall.interfaces!.ethernet, "sfp-6": { addresses: ["198.51.100.1/24"], ...settings } } },
});
const system = (settings: object): Partial<Device> => ({ system: { ...firewall.system, ...settings } });
const sourceNat = (rule: object): Partial<Device> => ({ firewall: { nat: { source: [rule] } } }) as Partial<Device>;
const LONG_NAME = "a".repeat(80);
const MANY_PORTS = Array.from({ length: 30 }, (_, index) => 1000 + 2 * index);
const PSK = { pre_shared_key: { secret: "EXAMPLE_PSK" } };
const PROPOSAL = {
    ike: { encryption: "aes256-cbc", integrity: "sha256", dh_group: 14 },
    esp: { encryption: "aes256-cbc", integrity: "sha256", dh_group: 14 },
};
const REMOTE_ACCESS = {
    local_address: "203.0.113.2",
    certificate: "vpn",
    ca_certificate: "ca",
    ...PROPOSAL,
    address_pool: ["10.8.0.10", "10.8.0.99"],
    traffic_selectors: ["10.0.0.0/8"],
};

const GAPS: Record<string, readonly [Partial<Device>, readonly string[]]> = {
    "the settings of the system": [
        system({ timezone: "Mars/Olympus", dns: { servers: ["192.0.2.51", "192.0.2.52", "192.0.2.53"] } }),
        [
            "system.timezone Mars/Olympus: Circuit has no FortiOS zone number for this timezone. Write a different timezone.",
            "system.dns.servers: FortiOS accepts a maximum of 2 servers of each address family. Remove the others.",
        ],
    ],
    "the number of SSH keys of a user": [
        system({
            users: {
                netops: {
                    role: "admin",
                    password: { secret: "EXAMPLE_NETOPS_PASSWORD" },
                    ssh_keys: ["ssh-ed25519 A", "ssh-ed25519 B", "ssh-ed25519 C", "ssh-ed25519 D"],
                },
            },
        }),
        ["system.users.netops.ssh_keys: FortiOS accepts a maximum of 3 keys for a user. Remove the others."],
    ],
    "the number of syslog collectors": [
        { monitoring: { syslog: [1, 2, 3, 4, 5].map((host) => ({ address: `192.0.2.${host}` })) } } as unknown as Partial<Device>,
        ["monitoring.syslog: FortiOS accepts a maximum of 4 collectors. Remove the others."],
    ],
    "the offload of one port": [
        port({ hardware_offload: false }),
        [
            "interfaces.ethernet.sfp-6.hardware_offload: FortiOS offloads traffic for each policy, and not for each interface. Remove hardware_offload.",
        ],
    ],
    "a peer on an interface that is not a tunnel": [
        port({ addresses: [{ address: "198.51.100.1/32", peer_address: "198.51.100.2" }] }),
        ["interfaces.ethernet.sfp-6.addresses with a peer: Only a tunnel can have a peer. Write only the address."],
    ],
    "a tunnel with VRRP and two address families": [
        {
            interfaces: {
                ...firewall.interfaces,
                gre: {
                    "gre-1": {
                        local_address: "192.0.2.99",
                        remote_address: "2001:db8:2::1",
                        addresses: [{ address: "10.0.0.1/30", peer_address: "10.0.0.2" }],
                        vrrp: [{ id: 1, address: "10.0.0.3" }],
                    },
                },
            },
        } as unknown as Partial<Device>,
        [
            "interfaces.gre.gre-1.local_address: No interface has the address 192.0.2.99. Write the address of an interface.",
            "interfaces.gre.gre-1: The two ends of the tunnel must be of the same address family. Write addresses of one family.",
            "interfaces.gre.gre-1.vrrp: A tunnel cannot have VRRP. Remove vrrp.",
        ],
    ],
    "the name of a loopback": [
        {
            interfaces: {
                ...firewall.interfaces,
                loopback: { modem: { addresses: ["10.0.0.1/32"] }, "loopback-for-bgp": { addresses: ["10.0.0.2/32"] } },
            },
        },
        [
            "interfaces.loopback.modem: FortiOS uses this name for one of its interfaces. Write a different name.",
            "interfaces.loopback.loopback-for-bgp: The name of an interface has a maximum of 15 characters on FortiOS. Write a shorter name.",
        ],
    ],
    "a blackhole in a VRF, and an interface that is not in the VRF": [
        {
            routing: {
                vrfs: { customers: {} },
                static_routes: [
                    { prefix: "10.1.0.0/16", blackhole: true, vrf: "customers" },
                    { prefix: "10.2.0.0/16", interface: "sfp-5", vrf: "customers" },
                ],
            },
        } as unknown as Partial<Device>,
        [
            "routing.static_routes 10.1.0.0/16, a blackhole in a VRF: On FortiOS, the VRF of a route is the VRF of its interface, and a blackhole has no interface. Remove vrf.",
            "routing.static_routes 10.2.0.0/16.interface: This interface is not in VRF customers. Write an interface of that VRF.",
        ],
    ],
    "the matches of source NAT": [
        sourceNat({
            if: { src: "10.0.0.0/24", src_address_set: "customers", protocol: "tcp", src_port: [80, 443], connection_state: ["new"] },
            then: "snat",
            to_address: "203.0.113.2",
        }),
        [
            "firewall.nat.source[0].if.src_port: FortiOS accepts only one port or one range here. Write a rule for each.",
            "firewall.nat.source[0].if: One side has a prefix and an address set. Write only one of the two.",
            "firewall.nat.source[0].if.connection_state and tcp_flags: Central NAT on FortiOS cannot match these. Remove them.",
        ],
    ],
    "the matches of destination NAT": [
        {
            firewall: {
                address_sets: { office: "external" },
                nat: {
                    destination: [
                        {
                            if: { dst: "203.0.113.2/32", src_address_set: "office", dst_port: [80, 443] },
                            then: "dnat",
                            to_address: "2001:db8:1::5",
                        },
                    ],
                },
            },
        } as unknown as Partial<Device>,
        [
            "firewall.nat.destination[0].if.src_address_set: Circuit does not have the addresses of this set, and a virtual IP accepts only addresses. Write the addresses.",
            "firewall.nat.destination[0], IPv6: Circuit builds a virtual IP on FortiOS only for IPv4. Write IPv4 addresses.",
            "firewall.nat.destination[0].if.dst_port: FortiOS accepts only one port or one range here. Write a rule for each.",
            "firewall.nat.destination[0].if.protocol: A rule with a port must have the protocol tcp or udp. Write one of these.",
        ],
    ],
    "the names of address sets": [
        { firewall: { address_sets: { [LONG_NAME]: ["192.0.2.0/24"], "circuit-office": ["192.0.2.0/24"] } } } as unknown as Partial<Device>,
        [
            `firewall.address_sets.${LONG_NAME}: The name of a set has a maximum of 79 characters on FortiOS. Write a shorter name.`,
            "firewall.address_sets.circuit-office: Circuit gives names that start with circuit- to its sets for management. Write a different name.",
        ],
    ],
    "the matches of a filter rule": [
        {
            firewall: {
                filter: {
                    forward: {
                        rules: [
                            { if: { src: "192.0.2.0/24", dst: "2001:db8::/32" }, then: "accept" },
                            {
                                if: { protocol: "tcp", dst_port: MANY_PORTS },
                                then: "accept",
                            },
                        ],
                    },
                },
            },
        } as unknown as Partial<Device>,
        [
            "firewall.filter.forward.rules[0]: The source and the destination must be of the same address family. Write addresses of one family.",
            "firewall.filter.forward.rules[1].if: This rule has too many ports for one service of FortiOS. Divide it into more rules.",
        ],
    ],
    "a DHCP server with five DNS servers": [
        {
            services: {
                dhcp_server: {
                    lan: {
                        interface: "sfp-6",
                        network: "198.51.100.0/24",
                        gateway: "198.51.100.1",
                        pool: ["198.51.100.10", "198.51.100.20"],
                        dns: ["192.0.2.1", "192.0.2.2", "192.0.2.3", "192.0.2.4", "192.0.2.5"],
                    },
                },
            },
        } as unknown as Partial<Device>,
        ["services.dhcp_server.lan.dns: FortiOS accepts a maximum of 4 DNS servers. Remove the others."],
    ],
    "a DHCPv6 server with a short lease and five DNS servers": [
        {
            services: {
                dhcpv6_server: {
                    lan: {
                        interface: "sfp-5",
                        pool: ["2001:db8:1::10", "2001:db8:1::20"],
                        lease_time: 60,
                        dns: ["2001:db8::1", "2001:db8::2", "2001:db8::3", "2001:db8::4", "2001:db8::5"],
                    },
                },
            },
        } as unknown as Partial<Device>,
        [
            "services.dhcpv6_server.lan.dns: FortiOS accepts a maximum of 4 DNS servers. Remove the others.",
            "services.dhcpv6_server.lan.lease_time 60: FortiOS accepts 300 to 8640000 seconds. Write a number in that range.",
        ],
    ],
    "a policy-based tunnel between IPv6 addresses": [
        {
            firewall: {
                ipsec: {
                    branch: {
                        local_address: "2001:db8:1::2",
                        remote_address: "2001:db8:9::1",
                        ...PSK,
                        ...PROPOSAL,
                        traffic_selectors: [{ local_prefix: "198.51.100.0/24", remote_prefix: "10.9.0.0/24" }],
                    },
                },
            },
        } as unknown as Partial<Device>,
        [
            "firewall.ipsec.branch.local_address: The two ends of a policy-based tunnel on FortiOS 6.2 must be IPv4 addresses. For IPv6, write a route-based tunnel in interfaces.ipsec.",
            "firewall.ipsec.branch.remote_address: The two ends of a policy-based tunnel on FortiOS 6.2 must be IPv4 addresses. For IPv6, write a route-based tunnel in interfaces.ipsec.",
        ],
    ],
    "the RADIUS servers and the DNS servers of remote access": [
        {
            services: {
                ipsec_remote_access: {
                    laptops: {
                        local_address: "203.0.113.2",
                        certificate: "vpn",
                        ca_certificate: "ca",
                        ...PROPOSAL,
                        address_pool: ["10.8.0.10", "10.8.0.99"],
                        dns: ["192.0.2.1", "192.0.2.2", "192.0.2.3", "192.0.2.4", "192.0.2.5"],
                        traffic_selectors: ["10.0.0.0/8"],
                        radius: [1, 2, 3, 4].map((host) => ({
                            address: `192.0.2.${host}`,
                            secret_key: { secret: "EXAMPLE_RADIUS" },
                            source_address: `203.0.113.${host}`,
                            auth_port: 1812 + host,
                            acct_port: 1813,
                            vrf: "customers",
                        })),
                    },
                },
            },
        } as unknown as Partial<Device>,
        [
            "services.ipsec_remote_access.laptops.dns: FortiOS accepts a maximum of 3 DNS servers. Remove the others.",
            "services.ipsec_remote_access.laptops.radius: FortiOS accepts a maximum of 3 servers. Remove the others.",
            "services.ipsec_remote_access.laptops.radius source_address: FortiOS sends to all servers from one address. Write the same address on each server.",
            "services.ipsec_remote_access.laptops.radius auth_port: FortiOS sends to all servers on one port. Write the same port on each server.",
            "services.ipsec_remote_access.laptops.radius[0].vrf: FortiOS 6.2 has no VRF setting for a RADIUS server. FortiOS 7.6.1 adds vrf-select. Remove vrf.",
            "services.ipsec_remote_access.laptops.radius[0].acct_port: At times, FortiOS 6.2.2 does not show the port of an accounting server. Thus the plan is not always empty. Remove acct_port, and the device uses 1813.",
            "services.ipsec_remote_access.laptops.radius[1].vrf: FortiOS 6.2 has no VRF setting for a RADIUS server. FortiOS 7.6.1 adds vrf-select. Remove vrf.",
            "services.ipsec_remote_access.laptops.radius[1].acct_port: At times, FortiOS 6.2.2 does not show the port of an accounting server. Thus the plan is not always empty. Remove acct_port, and the device uses 1813.",
            "services.ipsec_remote_access.laptops.radius[2].vrf: FortiOS 6.2 has no VRF setting for a RADIUS server. FortiOS 7.6.1 adds vrf-select. Remove vrf.",
            "services.ipsec_remote_access.laptops.radius[2].acct_port: At times, FortiOS 6.2.2 does not show the port of an accounting server. Thus the plan is not always empty. Remove acct_port, and the device uses 1813.",
            "services.ipsec_remote_access.laptops.radius[3].vrf: FortiOS 6.2 has no VRF setting for a RADIUS server. FortiOS 7.6.1 adds vrf-select. Remove vrf.",
            "services.ipsec_remote_access.laptops.radius[3].acct_port: At times, FortiOS 6.2.2 does not show the port of an accounting server. Thus the plan is not always empty. Remove acct_port, and the device uses 1813.",
        ],
    ],
    "the matches of a route rule": [
        {
            routing: {
                bgp: { asn: 64500, neighbors: { peer: { address: "203.0.113.1", asn: 64501, import: "from-peer" } } },
                prefix_sets: { own: ["198.51.100.0/24"], registry: { source: "irr", object: "AS-EXAMPLE" } },
                policies: {
                    "from-peer": [
                        { if: { prefix: "198.51.100.0/24", prefix_length: { min: 24, max: 24 }, prefix_set: "own" }, then: "accept" },
                        { if: { prefix_set: "registry", prefix_length: { min: 24, max: 24 } }, then: "accept" },
                        { communities: ["64500:1"] },
                    ],
                },
            },
        } as unknown as Partial<Device>,
        [
            "routing.policies.from-peer[0].if.prefix with prefix_length: Circuit writes only one of the two in a route map rule of FortiOS. Remove one.",
            "routing.policies.from-peer[0].if.prefix with prefix_set: Circuit writes only one of the two in a route map rule of FortiOS. Remove one.",
            "routing.policies.from-peer[1].if.prefix_length with a prefix set from a registry: Circuit does not build this on FortiOS at this time. Remove prefix_length.",
            "routing.policies.from-peer[2].communities: Circuit must change this rule into route rules before the FortiOS adapter reads it.",
        ],
    ],
    "IPv4 routes in an IPv6 BGP session": [
        {
            routing: {
                bgp: { asn: 64500, neighbors: { peer: { address: "2001:db8:1::1", asn: 64501, address_families: ["ipv4", "ipv6"] } } },
            },
        } as unknown as Partial<Device>,
        [
            "routing.bgp.neighbors.peer.address_families ipv4 on an IPv6 session: Circuit does not build this on FortiOS at this time. Add a neighbor with an IPv4 address.",
        ],
    ],
    "the DSCP and the ports of a marking rule, and the names of the classes": [
        {
            firewall: { address_sets: { office: ["192.0.2.0/24"], servers: ["2001:db8::/32"] } },
            qos: {
                marking: [
                    { if: { src_address_set: "office", dst_address_set: "servers" }, then: { dscp: "ef" } },
                    { if: { protocol: "tcp", family: "ipv4", dst_port: MANY_PORTS }, then: { dscp: "ef" } },
                ],
                classes: { [LONG_NAME]: { dscp: ["ef"] } },
            },
        } as unknown as Partial<Device>,
        [
            `qos.classes.${LONG_NAME}: With the DSCP ef, the name of a class on FortiOS has a maximum of 29 characters. Write a shorter name.`,
            "qos.marking[0]: Its source and its destination do not have the same address family. Write addresses of one family.",
            "qos.marking[1].if: This rule has too many ports for one service of FortiOS. Divide it into more rules.",
        ],
    ],
    "a scheduler with incorrect rates, and QoS on an interface of the management VDOM": [
        {
            system: { ...firewall.system, vdoms: { management: { name: "mgmt", interfaces: ["sfp-6"] } } },
            interfaces: {
                ethernet: {
                    ...firewall.interfaces!.ethernet,
                    "sfp-6": { addresses: ["198.51.100.1/24"], scheduler: "wan", qos_trust: ["dscp"] },
                },
            },
            qos: {
                classes: { voice: { dscp: ["ef"] }, best: { dscp: ["cs0"] }, bulk: { dscp: ["cs1"] } },
                schedulers: {
                    wan: {
                        rate: "1000500",
                        queues: [
                            { class: "voice", priority: "strict" },
                            { class: "best", share: 999 },
                            { class: "bulk", share: 1 },
                        ],
                    },
                },
            },
        } as unknown as Partial<Device>,
        [
            "interfaces.ethernet.sfp-6.scheduler: Circuit does not build this on an interface of the management VDOM at this time. Remove it.",
            "interfaces.ethernet.sfp-6.qos_trust: Circuit does not build this on an interface of the management VDOM at this time. Remove it.",
            "qos.schedulers.wan.rate: FortiOS accepts an integer in kbit/s, with a maximum of 16776000k. Write a different rate.",
            "qos.schedulers.wan.queues[0] without max: FortiOS reserves the max of a strict queue. Write max.",
        ],
    ],
    "BGP, addresses, NAT, and DHCP in transparent mode": [
        {
            connection: { host: "192.0.2.9", user: "netops" },
            interfaces: {
                bridge: { lan: { members: ["sfp-5", "sfp-6"] } },
                ethernet: { "mgmt-1": { addresses: ["2001:db8:1::2/64"] }, "sfp-5": {}, "sfp-6": {} },
            },
            management: { ssh: {} },
            routing: {
                bfd: {},
                bgp: { asn: 64500, neighbors: {} },
                static_routes: [{ prefix: "0.0.0.0/0", interface: "mgmt-1", bfd: true }],
            },
            firewall: { nat: { source: [] } },
        } as unknown as Partial<Device>,
        [
            "connection.host, in transparent mode, which a bridge must have: The device replies only on its management address, one IPv4 address that is not on a bridge. Write that address.",
            "interfaces.ethernet.mgmt-1.addresses, in transparent mode, which a bridge must have: The device has only one address, an IPv4 management address that is not on a bridge. Remove the other addresses.",
            "routing, in transparent mode, which a bridge must have: The device has only static routes. Remove bgp and ospf.",
            "routing.bfd, in transparent mode, which a bridge must have: We tested BFD only in NAT mode. Remove bfd.",
            "routing.static_routes[0], in transparent mode, which a bridge must have: A route must have a management address on the device. Write an IPv4 address on an interface that is not in a bridge.",
            "routing.static_routes[0], in transparent mode, which a bridge must have: A route can have only an IPv4 next hop, for the management address. Write only prefix and next_hop.",
            "routing.static_routes[0].bfd, in transparent mode, which a bridge must have: We tested BFD only in NAT mode. Remove bfd.",
            "firewall.nat, in transparent mode, which a bridge must have: Circuit does not build this at this time. Remove nat.",
            "management.ssh, in transparent mode, which a bridge must have: The device has no management address, and cannot reply. Write an IPv4 address on an interface that is not in a bridge.",
        ],
    ],
    "a tunnel and a VRF in the management VDOM": [
        {
            system: { ...firewall.system, vdoms: { management: { name: "mgmt", interfaces: ["sfp-5"] } } },
            routing: { vrfs: { customers: {} } },
            interfaces: {
                ethernet: { "sfp-5": { addresses: ["203.0.113.2/30"], vrf: "customers" } },
                ipsec: {
                    "vpn-1": {
                        local_address: "203.0.113.2",
                        remote_address: "203.0.113.1",
                        ...PSK,
                        ...PROPOSAL,
                        addresses: [{ address: "10.0.0.1/30", peer_address: "10.0.0.2" }],
                    },
                },
            },
        } as unknown as Partial<Device>,
        [
            "interfaces.ipsec.vpn-1.local_address, on sfp-5 in system.vdoms.management: A tunnel must be in root. Use an address on an interface of root.",
            "system.vdoms.management interface sfp-5 in VRF customers: Circuit does not build a VRF in the management VDOM. Remove vrf.",
        ],
    ],
    "two remote accesses, and one with the name of a tunnel": [
        {
            interfaces: {
                ...firewall.interfaces,
                ipsec: {
                    laptops: {
                        local_address: "203.0.113.2",
                        remote_address: "203.0.113.1",
                        ...PSK,
                        ...PROPOSAL,
                        addresses: [{ address: "10.0.0.1/30", peer_address: "10.0.0.2" }],
                    },
                },
            },
            services: {
                ipsec_remote_access: {
                    laptops: { ...REMOTE_ACCESS, traffic_selectors: ["10.0.0.0/8", "172.16.0.0/12"] },
                    "laptops-of-students": REMOTE_ACCESS,
                },
            },
        } as unknown as Partial<Device>,
        [
            "services.ipsec_remote_access.laptops-of-students: Circuit builds only one remote access on a FortiGate, because we tested only one. Write only one.",
            "services.ipsec_remote_access.laptops: A different IPsec tunnel has the same name, and FortiOS uses the name for the phase 1 of each. Rename one of the two.",
            "services.ipsec_remote_access.laptops.traffic_selectors has 2 selectors: We tested only one on FortiOS. Write one prefix that contains them all.",
            "services.ipsec_remote_access.laptops-of-students: Its phase 1 makes an interface with this name. Thus the name has a maximum of 15 characters. Write a shorter name.",
        ],
    ],
    "a rate limit on an interface of the management VDOM": [
        {
            ...system({ vdoms: { management: { name: "mgmt", interfaces: ["sfp-6"] } } }),
            ...port({ rate_limit: { input: "100M", output: "100M", per_prefix: { output: "10M" } } }),
        },
        [
            "interfaces.ethernet.sfp-6.rate_limit: Circuit does not build this on an interface of the management VDOM at this time. Remove it.",
            "interfaces.ethernet.sfp-6.rate_limit.per_prefix: The `per-ip-shaper` of FortiOS 6.2 counts a session for the address that started it. If the far end starts the session, the limit applies to the incorrect address. Remove this limit.",
        ],
    ],
    "a rate limit and a bridge": [
        {
            interfaces: {
                bridge: { lan: { members: ["sfp-5", "sfp-6"] } },
                ethernet: { "sfp-5": { rate_limit: { input: "100M", output: "100M" } }, "sfp-6": {} },
            },
        } as unknown as Partial<Device>,
        [
            "connection.host, in transparent mode, which a bridge must have: The device replies only on its management address, one IPv4 address that is not on a bridge. Write that address.",
            "interfaces.ethernet.sfp-5.rate_limit: Circuit does not build this in transparent mode at this time. Remove it.",
        ],
    ],
    "a scheduler without a rate, with RED, and with a depth": [
        {
            interfaces: { ethernet: { "sfp-5": { scheduler: "lan" }, "sfp-6": { scheduler: "wan" } } },
            qos: {
                classes: { voice: { dscp: ["ef"], pcp: [5] }, best: { dscp: ["cs0"] } },
                schedulers: {
                    lan: { queues: [{ class: "best", share: 100 }] },
                    wan: {
                        rate: "100M",
                        queues: [
                            { class: "voice", priority: "strict", max: "33333k", depth_packets: 1 },
                            { class: "best", share: 100, red: { min_threshold_percent: 10, max_threshold_percent: 20 } },
                        ],
                    },
                },
            },
        } as unknown as Partial<Device>,
        [
            "qos.classes.voice.pcp: A shaping policy of FortiOS 6.2 cannot match a PCP. Write the DSCPs of the packets in dscp.",
            "qos.schedulers.lan without rate: FortiOS divides the `outbandwidth` of an interface between the queues. Write rate.",
            "qos.schedulers.wan.queues[0].depth_packets: FortiOS accepts 5 to 10000 packets. Write a number in that range.",
            "qos.schedulers.wan.queues[0].max: FortiOS accepts only an integer percentage of the scheduler rate, 100M. Write a different max.",
            "qos.schedulers.wan.queues[1].red: RED on FortiOS must have a drop probability, and Circuit has no key for it. Write only depth_packets.",
        ],
    ],
    "the management access and the SNMP users": [
        {
            management: { native_protocol: { port: 542, interfaces: ["sfp-6"] }, ssh: { auth_retries: 3 } },
            monitoring: {
                snmp: {
                    users: { monitor: { auth: "sha256", auth_key: { secret: "EXAMPLE_SNMP" } } },
                    traps: [
                        { address: "192.0.2.10", user: "monitor", port: 162 },
                        { address: "192.0.2.11", user: "monitor", port: 1162 },
                    ],
                },
            },
        } as unknown as Partial<Device>,
        [
            "management.native_protocol.interfaces: The access for FortiManager uses only IP. Use allow to set a limit on the sources.",
            "management.native_protocol.port: The access for FortiManager always uses port 541. Remove port.",
            "management.ssh.auth_retries: FortiOS counts incorrect logins for each source, and not for each connection. Remove auth_retries.",
            "monitoring.snmp.users.monitor.auth sha256: FortiOS 6.2 has only SHA1 and MD5 for SNMP. Write one of these.",
            "monitoring.snmp.traps[1].port: On FortiOS, a community or a user has only one trap port, and a different receiver has a different port. Write the same port.",
        ],
    ],
    "the parts of the firewall that FortiOS does not have": [
        {
            firewall: {
                filter: {
                    output: { rules: [] },
                    input: {
                        rules: [
                            {
                                if: { src: "192.0.2.0/24", src_address_set: "office", out_interface: "sfp-5" },
                                then: "reject",
                                fast_path: true,
                            },
                        ],
                    },
                    forward: { rules: [{ if: { protocol: "tcp", tcp_flags: ["syn"] }, then: "drop" }] },
                },
                address_sets: { office: ["192.0.2.0/24"] },
                untracked: { rules: [] },
                conntrack_helpers: ["irc"],
            },
        } as unknown as Partial<Device>,
        [
            "firewall.filter.output: FortiOS does not filter the traffic that the device sends. Remove output.",
            "firewall.untracked: FortiOS tracks all sessions. Remove untracked.",
            "firewall.conntrack_helpers irc: FortiOS has no helper for this protocol. Remove it.",
            "firewall.filter.forward.rules[0].if.tcp_flags: A policy on FortiOS cannot match TCP flags. Remove tcp_flags.",
            "firewall.filter.input.rules[0].if: One side has a prefix and an address set. Write only one of the two.",
            "firewall.filter.input.rules[0].if.out_interface: The traffic of this rule goes to the device, and has no output interface. Remove out_interface.",
            "firewall.filter.input.rules[0].then reject: When FortiOS rejects traffic to the device, it sends no reply. Write drop.",
            "firewall.filter.input.rules[0].fast_path: The traffic of this rule goes to the device, and FortiOS cannot offload it. Remove fast_path.",
        ],
    ],
    "the interfaces of the management VDOM, with a tunnel": [
        {
            ...system({ vdoms: { management: { name: "mgmt", interfaces: ["sfp-6"] } } }),
            interfaces: {
                ...firewall.interfaces,
                gre: {
                    "gre-1": {
                        local_address: "203.0.113.2",
                        remote_address: "203.0.113.9",
                        addresses: [{ address: "10.0.0.1/30", peer_address: "10.0.0.2" }],
                    },
                },
                bridge: { lan: { members: ["sfp-5"] } },
            },
        } as unknown as Partial<Device>,
        [
            "connection.host, in transparent mode, which a bridge must have: The device replies only on its management address, one IPv4 address that is not on a bridge. Write that address.",
            "interfaces.ethernet.sfp-5.addresses, in transparent mode, which a bridge must have: The device has only one address, an IPv4 management address that is not on a bridge. Remove the other addresses.",
            "interfaces.ethernet.sfp-6.addresses, in transparent mode, which a bridge must have: The device has only one address, an IPv4 management address that is not on a bridge. Remove the other addresses.",
            "interfaces.gre.gre-1.addresses, in transparent mode, which a bridge must have: The device has only one address, an IPv4 management address that is not on a bridge. Remove the other addresses.",
            "system.vdoms with GRE or VXLAN tunnels (gre-1): FortiOS keeps these tunnels in a VDOM, and Circuit does not build that at this time. Remove the tunnels.",
            "system.vdoms with a bridge: A bridge must have transparent mode, and Circuit does not build that with VDOMs at this time. Remove one of the two.",
        ],
    ],
    "a LAG with a number, its port with an address, and VRRP for IPv6": [
        {
            interfaces: {
                ethernet: {
                    "sfp-5": { in_lag: "uplink", addresses: ["203.0.113.2/30"] },
                    "sfp-6": { addresses: ["2001:db8:2::2/64"], vrrp: [{ id: 6, address: "2001:db8:2::1" }] },
                },
                lag: { uplink: { id: 7 } },
            },
        } as unknown as Partial<Device>,
        [
            "interfaces.ethernet.sfp-5.addresses: A port in a LAG uses the settings of the LAG. Write addresses on the LAG.",
            "interfaces.ethernet.sfp-6.vrrp 6, IPv6: Circuit builds VRRP on FortiOS only for IPv4. Remove this group.",
            "interfaces.lag.uplink.id: On FortiOS, the key of a LAG is its name, and a LAG has no number. Remove id.",
        ],
    ],
    "a router ID without a protocol, and more VRFs than FortiOS has": [
        {
            routing: {
                router_id: "192.0.2.1",
                vrfs: Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`vrf-${index}`, {}])),
            },
        } as unknown as Partial<Device>,
        [
            "routing.router_id without OSPF or BGP: On FortiOS, only OSPF and BGP have a router ID. Remove router_id.",
            "routing.vrfs: FortiOS accepts a maximum of 31 VRFs. Remove the others.",
        ],
    ],
    "OSPF for IPv6 without a router ID, and BGP without an AS number": [
        { routing: { ospf: { address_families: ["ipv6"], areas: {} }, bgp: { neighbors: {} } } } as unknown as Partial<Device>,
        [
            "routing.bgp without asn: BGP on FortiOS must have an AS number. Write asn.",
            "routing.ospf for IPv6 without routing.router_id: OSPFv3 on FortiOS must have a router ID. Write routing.router_id.",
        ],
    ],
    "a scheduler with the offload, with a rule on the fast path, and with a rate limit": [
        {
            ...system({ hardware_offload: true }),
            interfaces: { ethernet: { "sfp-5": { scheduler: "wan", rate_limit: { output: "50M" } } } },
            firewall: { filter: { forward: { rules: [{ if: { protocol: "tcp" }, then: "accept", fast_path: true }] } } },
            qos: {
                classes: { best: { dscp: ["cs0"] } },
                schedulers: { wan: { rate: "100M", queues: [{ class: "best", share: 100 }] } },
            },
        } as unknown as Partial<Device>,
        [
            "system.hardware_offload with qos.marking or a scheduler: On FortiOS 6.2, the egress shaping profile does not apply to an offloaded session (Fortinet bug 469798). No test showed that FortiOS marks such a session. Write system.hardware_offload: false, and Circuit writes auto-asic-offload disable on each policy that accepts. As an alternative, remove qos.",
            "firewall.filter.forward.rules[0].fast_path with qos.marking or a scheduler: FortiOS 6.2 offloads the sessions of this rule, and an offloaded session gets no marking and no scheduler (Fortinet bug 469798). Remove fast_path.",
            "interfaces.ethernet.sfp-5.rate_limit with qos.marking or qos.classes: Each of the two must have its shaping policy, but FortiOS applies only one to a session. Write the rate in a scheduler.",
        ],
    ],
};

for (const [name, [change, gaps]] of Object.entries(GAPS))
    test(`FortiOS restrictions: ${name}`, () => expect(gapsOf(change)).toEqual([...gaps]));
