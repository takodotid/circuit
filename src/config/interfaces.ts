import type {
    HostAddress,
    IP,
    IPv4,
    IPv6,
    InterfaceAddress,
    Limit,
    MacAddress,
    Named,
    Prefix,
    QosTrust,
    Rate,
    Secret,
    TwoRateLimit,
} from "./common";
import type { RouteDistinguisher, VrfRouteTargets } from "./routing";

/** A limit for storm control: packets for each second, or a percentage of the link speed. */
export type Threshold =
    | {
          /** The number of packets for each second. */
          pps: number;
      }
    | {
          /** The percentage of the link speed. It is more than 0, and the maximum is 100. */
          percent: number;
      };

/** A type of frame. The ethertype in the frame header is 0x0800 for `ipv4`, 0x86DD for `ipv6`, and 0x0806 for `arp`. */
export type Ethertype = "ipv4" | "ipv6" | "arp";

/** A host on an access port, with its MAC address and its IP source addresses. */
export type BoundHost = {
    /** The MAC address of the host, for example `02:00:00:00:00:01`. This is the address of its network card, or of a virtual machine that has a bridge to that card. */
    mac: MacAddress;
    /** The IPv4 and IPv6 addresses that the host sends packets from. Each one is an address, or a prefix with a route to the host. Do not write the addresses that all hosts can always use. A host sends from `0.0.0.0` while it gets an address from DHCP. It sends from `::` while it checks that an address is free. It can always use its IPv6 link-local addresses. */
    addresses: readonly (IP | Prefix)[];
};

/** A virtual router address that this device and other devices on the same segment have together (VRRPv3, RFC 9568). */
export type Vrrp = {
    /** The virtual router ID, from 1 to 255. Use the same ID on all devices that have the address. */
    id: number;
    /** The virtual router address, without a length. */
    address: IP;
    /** The priority, from 1 to 254. The device with the highest priority becomes the master. The default is 100. */
    priority?: number;
    /** When this device starts again, it becomes the master again if its priority is higher than the priority of the master. The default is off. */
    preempt?: boolean;
    /** The number of seconds between two advertisements. The default is 1. */
    interval?: number;
};

/** The connection of this interface to an internet exchange, as a registry such as PeeringDB shows it. The addresses are the addresses of the interface. */
export type Exchange = {
    /** The name of the exchange. Circuit shows it in its output. */
    name: string;
    /** The capacity of the connection to the exchange, in Mbit/s. */
    speed: number;
    /** The ID of the exchange LAN at PeeringDB, which is its `ixlan_id`. */
    peeringdb_ixlan?: number;
};

/** An address with its length. On a point-to-point link, the far end can be out of the prefix of the address. For such a link, write `{ address, peer_address }`. */
export type Address =
    | InterfaceAddress
    | {
          /** The address of this device, with its length. */
          address: InterfaceAddress;
          /** The address of the far end. */
          peer_address: IP;
      };

/** The mode of a uRPF check (RFC 3704). */
export type UrpfMode = "strict" | "loose";

/** A prefix that a router advertisement announces (RFC 4861), and how hosts can use it. */
export type AdvertisedPrefix = {
    /** The prefix, such as `2001:db8:100:1::/64`. All bits after its length must be zero. Hosts make addresses only in a /64. */
    prefix: Prefix;
    /** The number of seconds for which an address from this prefix is valid. With the maximum, 4294967295, the address is always valid. On EOS, write `valid_lifetime` and `preferred_lifetime`, or write no lifetime. */
    valid_lifetime?: number;
    /** The number of seconds for which hosts use an address from this prefix for new connections. The maximum is `valid_lifetime`. */
    preferred_lifetime?: number;
    /** Hosts do not make addresses from the prefix. Use this for servers that have manual addresses. The prefix continues to tell the hosts that it is on the link. Without this field, Circuit shows a warning for a prefix that is not a /64. */
    disable_autoconfiguration?: true;
};

/** The contents of the router advertisements of this interface (RFC 4861). The default of each field is the default of the device. */
export type RouterAdvertisement = {
    /** The maximum number of seconds between two advertisements, from 4 to 1800. The device sends each one after a random time. The minimum of that time is one third of this value. */
    interval?: number;
    /** The number of seconds for which hosts can use this router as their gateway, from 0 to 9000. With 0, hosts do not use it as their gateway. The minimum of a different value is `interval`. */
    lifetime?: number;
    /** The prefixes that the advertisement announces. The default is each IPv6 network of the interface. */
    prefixes?: readonly AdvertisedPrefix[];
    /** The DNS servers that the advertisement announces (RDNSS, RFC 8106). */
    dns_servers?: readonly IPv6[];
    /** The domains that the advertisement announces (DNSSL, RFC 8106). A host adds one of them to a name without a domain, such as `mail` for `mail.example.net`. */
    dns_search_list?: readonly string[];
    /** Hosts get an address from a DHCPv6 server, such as `services.dhcpv6_server` (the M flag). */
    managed?: true;
    /** Hosts get other settings, such as DNS servers, from a DHCPv6 server (the O flag). */
    other_config?: true;
};

/** The uRPF check of each family. For each family that you write, the interface must have an address of that family. */
export type Urpf = {
    /** The check of IPv4 packets. */
    ipv4?: UrpfMode;
    /** The check of IPv6 packets. */
    ipv6?: UrpfMode;
};

/** The layer 3 settings of all interfaces that can have an address. `Vrf` is the VRF names of the device. */
export type Routed<Vrf extends string> = {
    /** The addresses, with their length. On a point-to-point link, the far end can be out of the prefix of the address. For such a link, write `{ address, peer_address }`. */
    addresses?: readonly Address[];
    /**
     * Unicast Reverse Path Forwarding (uRPF, RFC 3704) checks the source of each packet that comes in on this interface. If the check rejects the source, the device discards the packet. With `strict`, the best route to the source must go out through this interface. With `loose`, the device needs only a route to the source. The default is the default of the device.
     *
     * The check always rejects a source with a blackhole route. Thus a blackhole route for the prefix of an attacker also discards the packets from that prefix (S/RTBH, RFC 5635).
     *
     * RouterOS checks IPv4 only, with one mode for the full router. Write the same `ipv4` on each interface that has an IPv4 address. On RouterOS, `strict` is experimental together with VRFs or routing tables.
     *
     * For the limits of FortiOS, Junos, and VRP, refer to the page of the platform in the reference.
     */
    urpf?: Urpf;
    /** Send IPv6 router advertisements on this interface. Hosts use them to find their gateway and to make addresses. `true` announces each IPv6 network of the interface with the default settings of the device. The default is off. */
    ipv6_ra?: boolean | RouterAdvertisement;
    /** Replaces `system.hardware_offload` for the traffic that the device routes through this interface. The firewall applies only to traffic that the software forwards. */
    hardware_offload?: boolean;
    /** The virtual router addresses on this interface. */
    vrrp?: readonly Vrrp[];
    /** The VRF that this interface routes in, from `routing.vrfs`. The default is the main routing table. */
    vrf?: Vrf;
    /** If the interface connects to an internet exchange, write this field. Circuit does not send it to the device. `circuit sync peeringdb` publishes it to PeeringDB. */
    exchange?: Exchange;
};

/** The spanning tree settings of one port. */
export type PortStp = {
    /** The port connects to a host and not to a switch. Thus the port starts to forward immediately. */
    edge?: boolean;
    /** The path cost. A lower cost is better. Without this field, the device calculates the cost from the port speed. */
    cost?: number;
    /** The port priority, from 0 to 240 in steps of 16. A lower priority is better. */
    priority?: number;
    /** BPDU guard: if a BPDU comes in on the port, the device disables the port. Thus a switch on a host port cannot join the spanning tree. The port stays down until a person enables it again. This field is only for a port or LAG that switches a VLAN. This field also needs `edge: true` and `switching.stp`. */
    bpdu_guard?: true;
    /** With `root` (root guard), the port cannot become the root port. While the port receives BPDUs from a better root bridge, it blocks traffic. Use it on a port to a switch that must not become the root, such as a customer switch. This field is only for a port or LAG that switches a VLAN. This field needs `switching.stp`. */
    guard?: "root";
};

/** The device discards flooded traffic above these limits. */
export type StormControl = {
    /** The limit for broadcast frames, which go to all hosts. */
    broadcast?: Threshold;
    /** The limit for multicast frames, which go to a group. */
    multicast?: Threshold;
    /** The limit for frames to a MAC address that the switch does not know. */
    unknown_unicast?: Threshold;
};

/** One VLAN to which a port gives a different tag. `Vlan` is the VLAN names of the device. */
export type VlanTranslation<Vlan extends string> = {
    /** The VLAN ID on the cable of this port, from 1 to 4094. */
    from: number;
    /** The VLAN in which the device switches the frame, from `trunk_vlans`. */
    to: Vlan;
};

/** The VLAN settings of a port or LAG. A port or LAG without these settings is routed. If a port is a member of a LAG, write these settings on the LAG. `Vlan` is the VLAN names of the device. */
export type Switched<Vlan extends string> = {
    /** The one VLAN of this port or LAG, from `switching.vlans`. Its frames are untagged. */
    access_vlan?: Vlan;
    /** The VLANs that this port or LAG transmits with a tag, from `switching.vlans`. */
    trunk_vlans?: readonly Vlan[];
    /** The VLAN for the untagged frames on a trunk, from `switching.vlans`. This field needs `trunk_vlans`. */
    native_vlan?: Vlan;
    /**
     * QinQ: the device adds the tag of this VLAN to all frames that come in on this port or LAG, tagged or untagged. It removes the tag from each frame that goes out. Thus the VLANs of a customer go across your network in one VLAN, from `switching.vlans`. A trunk transmits this VLAN with the `tpid` of the trunk, and each frame is 4 bytes longer.
     *
     * DHCP snooping, ARP inspection, and RA guard do not check the frames in this VLAN. Do not write this field together with `dhcp_trusted`, `ra_trusted`, `ethertypes`, or `ingress_acl`. Do not write it together with `access_vlan` or `trunk_vlans`. The VLAN cannot be in a private VLAN. A VLAN interface on this VLAN must have an `inner_vlan_id`.
     */
    qinq_vlan?: Vlan;
    /**
     * The TPID of the VLAN tags that this port or LAG sends and accepts (OpenConfig `tpid`). `0x8100` is the customer tag of 802.1Q, and it is the default. `0x88a8` is the service tag (S-tag) of IEEE 802.1ad. Use it, for example, on a trunk that transmits QinQ VLANs to a different provider. Write the same value at the far end.
     *
     * A frame with a different TPID is untagged for this port. For example, an access port with `0x88a8` accepts a frame with the tag 0x8100 into its VLAN. That tag stays in the frame.
     */
    tpid?: "0x8100" | "0x88a8";
    /** VLAN translation (IEEE 802.1Q VID translation). A frame that comes in with the tag `from` goes into VLAN `to`. A frame of VLAN `to` goes out with the tag `from`. Thus a switch or a customer at the far end can keep its VLAN IDs, such as `[{ from: 20, to: "mgmt" }]`. Each `to` is one of `trunk_vlans`, and you can write it only one time. A `from` cannot be the ID of a VLAN on this port. */
    vlan_translation?: readonly VlanTranslation<Vlan>[];
    /** Replaces `switching.stp` for this port. With `false`, the port does not send BPDUs, and it ignores the BPDUs that it receives. */
    stp?: boolean | PortStp;
    /** The device discards flooded traffic above these limits. */
    storm_control?: StormControl;
    /** The maximum number of MAC addresses that this port or LAG learns. The minimum is 1. The device discards frames from all other source MAC addresses. An exchange writes 1 on the port of a member, and thus each member sends from one router only. The default is no limit. */
    mac_limit?: number;
    /** The only types of frame that this port or LAG accepts. Write one or more types, and each type only one time. The device discards all other types. An exchange accepts `ipv4`, `ipv6`, and `arp` on the port of a member. The default is all types. */
    ethertypes?: readonly Ethertype[];
    /**
     * The only hosts that can use this access port. The port accepts frames and ARP only from the MAC addresses of these hosts, and IP packets only from their addresses. The device discards all other traffic. Thus a host cannot use the address of its neighbor. The default is all hosts.
     *
     * The port also accepts the source addresses that all hosts use: `0.0.0.0` for DHCP, the IPv6 link-local addresses, and `::`. A server can have a management card on the same cable, or virtual machines with a bridge to the cable. For such a server, write each MAC address. This field needs `access_vlan`.
     */
    bound_to?: readonly BoundHost[];
    /** The port or LAG accepts the messages of DHCP servers. Use this for the uplink to the DHCP server. This field needs `switching.dhcp_snooping`. */
    dhcp_trusted?: true;
    /** The port or LAG accepts router advertisements. Use this for the uplink to the router. This field needs `switching.ra_guard`. */
    ra_trusted?: true;
};

/**
 * The far end of a cable: a different device of the project, and its port. The VLAN settings of the two ends must agree, and the far end must have a link back to this port. Two differences are permitted. An access port can go to a port with an address. If the far end cannot have a `native_vlan`, such as on FortiOS, this end can have one that no other port, LAG, or interface of the device uses.
 *
 * Write the far end in the `description` of the port, as `<far device> <far port as that device prints it>`, such as `fw-01 port6`. Circuit shows a warning if they are different, but it does not write the description for you.
 */
export type DeviceLink = {
    /** The `name` of the device at the far end. */
    device: string;
    /** The port on that device, such as `sfp-2`. */
    port: string;
    /** The equipment between the two ends when the cable does not go directly to the far end. An example is the local loop or the layer 2 transport of a carrier: `"Zayo local loop"`. On such a link, LLDP finds the switches of the carrier and not the far end. Thus Circuit does not check the LLDP neighbor of this port. Write the same carrier at the two ends. */
    through?: string;
    outside?: never;
};

/** The far end of a cable to equipment that is not in the project, such as a carrier, an exchange, a server, or its management card. Studio shows this equipment. Circuit does not examine the far end. */
export type OutsideLink = {
    /** The name of the equipment, such as `"Example ISP"`. Ports with the same name go to the same equipment. */
    outside: string;
    device?: never;
    port?: never;
    through?: never;
};

/** The far end of the cable: a port of a device of the project, or equipment that is not in the project. */
export type Link = DeviceLink | OutsideLink;

/** The position of a default route from a DHCP server: a table, and the distance in that table. */
export type DhcpDefaultRoute<Table extends string> = {
    /** The table for the route: one of `routing.tables`, or `main`. The default is `main`. */
    routing_table?: Table | "main";
    /** The preference between routes to the same prefix. The device uses the route with the lowest distance. The default is 1. */
    distance?: number;
};

/** Get an IPv4 address from a DHCP server on the link, such as the modem of an ISP. The device does not use the DNS servers and time servers that the DHCP server gives. It uses `system.dns` and `system.ntp`. */
export type DhcpClient<Table extends string> = {
    /** The tables for the default route from the server, each with its distance. The default is `main`, the main routing table, with distance 1. An empty list installs no default route. */
    default_routes?: readonly DhcpDefaultRoute<Table>[];
};

/** A port of the device. Its key is `<type>-<number>`, such as `sfp-4`. Circuit disables all ports that the device does not list. */
export type Port<
    Vlan extends string,
    Acl extends string,
    Lag extends string,
    Vrf extends string,
    Table extends string = string,
    Scheduler extends string = string,
> = Routed<Vrf> &
    Switched<Vlan> & {
        /** The equipment that the port connects to. On a port with a `link`, write the far end as `<far device> <far port as that device prints it>`. */
        description?: string;
        /** The size of the largest IP packet, in bytes. The default is 1500. */
        mtu?: number;
        /** A specified speed, for an optic that is slower than the cage. Without this field, the port negotiates the speed. */
        speed?: "100m" | "1g" | "10g" | "25g" | "40g" | "50g" | "100g";
        /** Forward error correction (FEC), which repairs bit errors on fast links. The two ends of the cable must have the same value. `rs` is RS-FEC (IEEE 802.3 Clause 91, Reed-Solomon), and `base_r` is BASE-R FEC (Clause 74, FireCode). `off` disables FEC. Without this field, the platform selects the mode. */
        fec?: "rs" | "base_r" | "off";
        /** Replaces `switching.lldp` for this port. */
        lldp?: boolean;
        /** The hardware ACL for the traffic that comes in on this port, from `switching.acls`. */
        ingress_acl?: Acl;
        /** The LAG that this port is a member of, from `interfaces.lag`. Write all other settings on the LAG. */
        in_lag?: Lag;
        /** The far end of the cable: a device and its port in the same project, or equipment outside the project, as `{ outside: "Example ISP" }`. Circuit checks that a device at the far end has a link back. It shows a warning if `description` does not agree with the link. */
        link?: Link;
        /** Also get an IPv4 address from a DHCP server on the link. The port has this address together with the addresses in `addresses`. The default is off. */
        dhcp_client?: DhcpClient<Table>;
        /** Limits the traffic that goes out through this port to a rate, with a queue. The default is no limit. */
        shaping?: Shaping;
        /** Limits the traffic through this port, in each direction. The default is no limit. */
        rate_limit?: RateLimit;
        /** How this port sends its egress traffic by class: one of `qos.schedulers`. Do not write it together with `shaping` or `rate_limit.output`. Without this field, the port keeps the queues of its platform. The platforms page shows these queues. */
        scheduler?: Scheduler;
        /**
         * The marks of an ingress packet that select its class in `qos.classes`: the DSCP, the PCP, or the two marks. If you write the two marks, the DSCP comes first. Write `["dscp"]` on a link to your core, where you trust the marks.
         *
         * Without this field, or with an empty list, the port does not trust the marks. Thus the packet gets `default_class`, unless a marking rule gives it a different class. Trust only selects the class. The packet keeps its DSCP and PCP, unless a marking rule writes them.
         */
        qos_trust?: readonly QosTrust[];
    };

/** Limits the traffic through an interface to a rate, in each direction. The platform puts the traffic above the rate in a queue, or discards it. */
export type RateLimit = {
    /** The limit for the traffic that comes in on the interface: one rate, or two rates with `pir`. */
    input?: Limit | TwoRateLimit;
    /** The limit for the traffic that goes out through the interface: one rate, or two rates with `pir`. Do not write it together with `shaping`. */
    output?: Limit | TwoRateLimit;
    /** Also gives a limit to each prefix on the side of the interface, such as each customer on a VLAN interface. Without this field, only the full interface has a limit. */
    per_prefix?: PerPrefix;
};

/**
 * A rate for each prefix of these lengths. For example, `{ ipv4: 32, ipv6: 64, input: "5M", output: "20M" }` is for each IPv4 address and each IPv6 /64. Write `input`, `output`, or the two rates.
 *
 * The device counts ingress traffic by its source, and egress traffic by its destination. Thus write this field on the interface to the customers. The IPv4 traffic and the IPv6 traffic of a customer each get these rates. If the full interface also has an `input` and an `output`, all prefixes together use those limits.
 */
export type PerPrefix = {
    /** The prefix length, from 1 to 32. Use 32 for each address, or a shorter length, such as 30, for each network of that length. */
    ipv4: number;
    /** The prefix length, from 1 to 128. Use 128 for each address, or a shorter length, such as 64 or 56, for the network of each customer. */
    ipv6: number;
    /** The rate for the traffic from each prefix, which comes in on the interface. */
    input?: Rate;
    /** The rate for the traffic to each prefix, which goes out through the interface. Do not write it together with `shaping`. */
    output?: Rate;
};

/** Limits the traffic that goes out through an interface to a rate, with a queue. CAKE is FQ-CoDel (RFC 8290) with a shaper. It keeps the latency low during a high load. For this, the rate must be less than the speed of the slowest link on the path. */
export type Shaping = {
    /** The queue algorithm: `cake`. */
    algorithm: "cake";
    /** The maximum rate, in Mbit/s. */
    mbps: number;
};

/** The settings of all interfaces that are not ports of the device. */
export type Base<Vrf extends string> = Routed<Vrf> & {
    /** The function of the interface. */
    description?: string;
    /** The size of the largest IP packet, in bytes. */
    mtu?: number;
    /** Limits the traffic that goes out through this interface to a rate, with a queue. The default is no limit. */
    shaping?: Shaping;
};

/** A layer 3 interface on a VLAN. */
export type VlanInterface<Vlan extends string, Vrf extends string, Scheduler extends string = string> = Base<Vrf> & {
    /** The VLAN of this interface, from `switching.vlans`. With `inner_vlan_id`, the tag of this VLAN is the outer tag. */
    vlan: Vlan;
    /** QinQ: the ID of the inner tag, from 1 to 4094 (OpenConfig `inner-vlan-id`). The interface terminates one customer VLAN in `vlan`, as a BNG or a PE does, such as `{ vlan: "olt-3", inner_vlan_id: 1001 }`. It accepts the frames of `vlan` that have this ID in the inner tag, and it sends its frames with the two tags. The outer tag has the `tpid` of the ports that transmit `vlan`. The inner tag has the TPID 0x8100. */
    inner_vlan_id?: number;
    /** A different MAC address from the other VLAN interfaces of the device. A gateway in front of a transparent firewall needs this field, because the frames to that gateway come back on a different VLAN. If the MAC address is the same, the bridge accepts these frames and does not forward them. At this time, only RouterOS can set it. */
    mac?: MacAddress;
    /**
     * Addresses in the subnet of the interface that are in a different location. The device answers ARP for them with the MAC address of the interface, and then routes their traffic.
     *
     * This is for an address that you moved from the subnet to a different link. The hosts on the subnet continue to look for it there. Give the device a route to each address, such as a static route. RouterOS answers only while it has this route. The default is none.
     */
    proxy_arp?: readonly IPv4[];
    /** Limits the traffic through this VLAN interface, in each direction. The default is no limit. */
    rate_limit?: RateLimit;
    /** How this VLAN interface sends its egress traffic by class: one of `qos.schedulers`. Do not write it together with `shaping` or `rate_limit.output`. Without this field, the VLAN interface keeps the queues of its platform. The platforms page shows these queues. */
    scheduler?: Scheduler;
    /**
     * The marks of an ingress packet that select its class in `qos.classes`: the DSCP, the PCP, or the two marks. If you write the two marks, the DSCP comes first. Write `["dscp"]` on a link to your core, where you trust the marks.
     *
     * Without this field, or with an empty list, the VLAN interface does not trust the marks. Thus the packet gets `default_class`, unless a marking rule gives it a different class. Trust only selects the class. The packet keeps its DSCP and PCP, unless a marking rule writes them.
     */
    qos_trust?: readonly QosTrust[];
};

/** An interface that is always up and is not on a link. Use it for addresses that must not be related to a link. Packets do not come in on it, and thus it has no `urpf`. */
export type Loopback<Vrf extends string> = Omit<Base<Vrf>, "urpf">;

/** How a LAG finds a member that does not transmit traffic. The LAG sends an ARP request to each target through each member, one time in each `interval_ms`. If a member gets no reply, the LAG removes it until it gets a reply again. If the link of a member stays up when the path after it is down, use this field. An example is a tunnel. */
export type LinkCheck = {
    /** The addresses that must reply, in the subnet of the LAG, such as the address of the far end on the LAG. */
    arp_targets: readonly IP[];
    /** The number of milliseconds between two requests, an integer above 0. */
    interval_ms: number;
};

/** A link aggregation. Each member is a port or an EoIP tunnel that has the name of this LAG in `in_lag`. */
export type Lag<Vlan extends string, Vrf extends string, Scheduler extends string = string> = Base<Vrf> &
    Switched<Vlan> & {
        /**
         * How the members join the LAG. With `lacp`, the device agrees on the members with the far end. With `static`, the members join without LACP. The default is `lacp`.
         *
         * With `round_robin`, the LAG sends each packet through the next member in the sequence (the balance-rr mode of Linux). Thus one flow uses all members. This mode does not use LACP. A LAG with EoIP members must have `round_robin`.
         */
        mode?: "lacp" | "static" | "round_robin";
        /** The number of the LAG, on platforms where a LAG has a number and not a name. The default is its position in the list of LAGs of the device. */
        id?: number;
        /** Use ARP to find and remove a member that does not transmit traffic. Without this field, the LAG uses only the link state of each member. */
        link_check?: LinkCheck;
        /** A specified MAC address. Without this field, the LAG uses the MAC address of a member. A tunnel can get a new MAC address each time that the device starts. But the far end keeps the previous address in its ARP table. */
        mac?: MacAddress;
        /** Limits the traffic through this LAG, in each direction. The default is no limit. */
        rate_limit?: RateLimit;
        /** How this LAG sends its egress traffic by class: one of `qos.schedulers`. Do not write it together with `shaping` or `rate_limit.output`. Without this field, the LAG keeps the queues of its platform. The platforms page shows these queues. */
        scheduler?: Scheduler;
        /**
         * The marks of an ingress packet that select its class in `qos.classes`: the DSCP, the PCP, or the two marks. If you write the two marks, the DSCP comes first. Write `["dscp"]` on a link to your core, where you trust the marks.
         *
         * Without this field, or with an empty list, the LAG does not trust the marks. Thus the packet gets `default_class`, unless a marking rule gives it a different class. Trust only selects the class. The packet keeps its DSCP and PCP, unless a marking rule writes them.
         */
        qos_trust?: readonly QosTrust[];
    };

/** A GRE tunnel. */
export type Gre<Vrf extends string> = Base<Vrf> & {
    /** The tunnel endpoint on this device, with or without its length. */
    local_address: HostAddress;
    /** The tunnel endpoint at the far end. */
    remote_address: IP;
};

/** A point-to-point VXLAN tunnel. */
export type Vxlan<Vrf extends string> = Base<Vrf> & {
    /** The VXLAN segment ID, from 1 to 16777215. Use the same ID at the two ends. */
    vni: number;
    /** The tunnel endpoint on this device, with or without its length. */
    local_address: HostAddress;
    /** The tunnel endpoint at the far end. */
    remote_address: IP;
    /** The UDP port. The default is 4789. */
    port?: number;
    /** A specified MAC address. With it, the tunnel keeps the MAC address that the far end learned, also after you make the tunnel again. */
    mac?: MacAddress;
    access_vlan?: never;
    evpn?: never;
};

/** The EVPN instance of one VXLAN segment: the EVPN routes that it sends and accepts through BGP. */
export type VxlanEvpn = {
    /** Identifies the EVPN routes of this segment in BGP, and keeps them isolated from the routes of other segments. It is the address of this VTEP and a number, such as `192.0.2.1:10100` (RFC 7432, section 7.9). Each EVPN segment and each VRF of the device must have a different one. */
    route_distinguisher: RouteDistinguisher;
    /** The targets of the EVPN routes that the segment accepts, and the targets that its routes contain. An example is `{ import: ["64500:10100"], export: ["64500:10100"] }`. The segment uses the routes with an `import` target to find the far VTEPs (type 3 routes) and their MAC addresses (type 2 routes). Write the same targets on each VTEP of the segment. */
    route_targets: VrfRouteTargets;
};

/**
 * A VXLAN segment (RFC 8365) that is a port of a VLAN, as a pseudowire is. BGP EVPN (RFC 7432) finds the far VTEPs of the segment and their MAC addresses. Thus the segment has no `remote_address`. One VLAN has one segment, with a different VNI for each segment.
 *
 * Each VTEP announces its address in a type 3 route, and each MAC address that it learns in a type 2 route. It sends one copy of each broadcast to each far VTEP (ingress replication). The segment needs a BGP neighbor with `l2vpn-evpn` in its `address_families`.
 */
export type EvpnVxlan<Vlan extends string> = {
    /** The function of the segment. */
    description?: string;
    /** The VXLAN segment ID, from 1 to 16777215. Use the same ID on each VTEP of the segment. */
    vni: number;
    /** The VTEP address of this device, with or without its length, such as the address of the loopback. An interface of the device must have this address. All EVPN segments of the device use the same address. The far VTEPs send the frames of the segment to it. */
    local_address: HostAddress;
    /** The UDP port. The default is 4789. Use the same port on each VTEP of the segment. */
    port?: number;
    /** A specified MAC address for the interface of the segment. */
    mac?: MacAddress;
    /** The VLAN that this segment is a port of, from `switching.vlans`. The segment transmits the frames without the VLAN tag. Thus the VLAN ID can be different on each VTEP. */
    access_vlan: Vlan;
    /** The settings for BGP EVPN, which finds the far VTEPs and their MAC addresses. */
    evpn: VxlanEvpn;
    remote_address?: never;
} & { [K in Exclude<keyof Base<string>, "description">]?: never };

/** An EoIP tunnel (Ethernet-over-IP). This is the GRE tunnel of MikroTik, IP protocol 47, with Ethernet frames in it. It transmits layer 2 between two routers, and thus it can be a member of a LAG. The two ends use the same `tunnel_id`. */
export type Eoip<Lag extends string, Vrf extends string> = Base<Vrf> & {
    /** The tunnel endpoint on this device, with or without its length. */
    local_address: HostAddress;
    /** The tunnel endpoint at the far end. */
    remote_address: IP;
    /** The number of the tunnel, from 0 to 65535. Use the same number at the two ends. Use a different number for each EoIP tunnel on the device. */
    tunnel_id: number;
    /** The LAG that this tunnel is a member of, from `interfaces.lag`. */
    in_lag?: Lag;
};

/**
 * An Ethernet pseudowire (RFC 4448) across the MPLS core to a different PE. LDP configures it with the PWid FEC (RFC 8077). It is a port of the device in its VLANs, with one of `access_vlan`, `trunk_vlans`, and `qinq_vlan`. A pseudowire needs `routing.mpls`.
 *
 * If the port of a customer is in the same VLAN, the pseudowire transmits the frames of that port to the far PE. This is a point-to-point service (VPWS). If one VLAN has two or more pseudowires, the PEs make a VPLS (RFC 4762). A frame from one pseudowire does not go out through a different pseudowire.
 */
export type Pseudowire<Vlan extends string> = {
    /** The function of the pseudowire, such as the customer and its far site. */
    description?: string;
    /** The LSR ID of the far PE, which is its `routing.mpls.ldp.lsr_id`. */
    peer: IPv4;
    /** The ID of the pseudowire, from 1 to 4294967295. Use the same ID at the two ends. Each pseudowire from the device to one peer must have a different ID. */
    pw_id: number;
    /** The one VLAN of this pseudowire, from `switching.vlans`. The pseudowire transmits its frames without the VLAN tag (raw mode, RFC 4448, section 4.4.1). It accepts untagged frames only. */
    access_vlan?: Vlan;
    /**
     * The VLANs that the pseudowire transmits, from `switching.vlans`. Each frame keeps the tag of its VLAN (tagged mode, PW type 4, RFC 4448, section 4.4.1). At the far PE, the frame goes into the VLAN with that ID. All frames have a tag, and thus there is no native VLAN.
     *
     * Also write the same VLAN IDs in `trunk_vlans` on the pseudowire at the far PE. The two ends must use the same mode, tagged or raw (RFC 4448).
     */
    trunk_vlans?: readonly Vlan[];
    /** QinQ, from `switching.vlans`: the device adds the tag of this VLAN to all frames from the far PE, tagged or untagged. It removes the tag from each frame that goes out through the pseudowire. Thus the VLANs of a customer go across in one of your VLANs. Each frame keeps its tags (raw mode, RFC 4448, section 4.4.1). */
    qinq_vlan?: Vlan;
    /** The MTU that the pseudowire tells the far PE, from 1 to 65535 bytes. It is the size of the largest frame without its Ethernet header (RFC 8077, section 6.4). Write the same MTU at the far PE. If the two are different, RFC 8077 keeps the pseudowire down. The default is the default of the platform, which is 1500 on RouterOS. */
    mtu?: number;
    /** Put the control word (RFC 4385) in front of each frame. Then a P router that divides traffic between links cannot identify a frame as an IP packet by accident (RFC 4448, section 4.6). The default is the default of the platform, which is off on RouterOS. */
    control_word?: boolean;
};

/** An encryption algorithm with its key length in bits (IANA, IKEv2 Transform Type 1). A `gcm` algorithm also gives integrity protection (AEAD, RFC 4106 and RFC 5282). Do not write `integrity` with it. */
export type IpsecEncryption = "aes-128-cbc" | "aes-256-cbc" | "aes-128-gcm" | "aes-256-gcm";

/** An integrity algorithm (IANA, IKEv2 Transform Type 3). It is HMAC with SHA-256 or SHA-512, and it sends the first 128 or 256 bits of the result (RFC 4868). */
export type IpsecIntegrity = "hmac-sha2-256-128" | "hmac-sha2-512-256";

/** A Diffie-Hellman group, by its IANA number. Groups 14, 15, and 16 are MODP groups of 2048, 3072, and 4096 bits (RFC 3526). Groups 19, 20, and 21 are Elliptic Curve groups of 256, 384, and 521 bits (RFC 5903). */
export type DhGroup = 14 | 15 | 16 | 19 | 20 | 21;

/** The IKE SA (RFC 7296), which authenticates the peer and makes the keys of the ESP SA. The two ends must have the same algorithms. */
export type IpsecIke = {
    /** The algorithm that encrypts the IKE messages. */
    encryption: IpsecEncryption;
    /** The integrity algorithm. A `cbc` encryption needs this field. If `encryption` is a `gcm` algorithm, do not write this field. */
    integrity?: IpsecIntegrity;
    /** The pseudorandom function (PRF) that makes the keys (IANA, IKEv2 Transform Type 2, RFC 4868). */
    prf: "hmac-sha2-256" | "hmac-sha2-512";
    /** The Diffie-Hellman group for the keys. */
    dh_group: DhGroup;
    /** The number of seconds before the device makes the IKE SA again, with new keys. */
    lifetime: number;
};

/** The ESP SA (RFC 4303), which encrypts the packets in the tunnel. The two ends must have the same algorithms. */
export type IpsecEsp = {
    /** The algorithm that encrypts the packets. */
    encryption: IpsecEncryption;
    /** The integrity algorithm. A `cbc` encryption needs this field. If `encryption` is a `gcm` algorithm, do not write this field. */
    integrity?: IpsecIntegrity;
    /** The group for a Diffie-Hellman exchange each time that the device makes the SA again (PFS, Perfect Forward Secrecy). Without this field, the new keys come from the keys of the IKE SA. */
    pfs_group?: DhGroup;
    /** The number of seconds before the device makes the SA again, with new keys. */
    lifetime: number;
};

/** The liveness check (RFC 7296, section 2.4), also known as dead peer detection. If no packet comes from the peer for `interval` seconds, the device sends it an empty IKE request. If the peer does not answer `retries` requests in sequence, the peer is dead. Then the tunnel goes down until IKE makes it again. */
export type IpsecLivenessCheck = {
    /** The number of seconds without a packet from the peer before the device sends a request. This is also the time between two requests. */
    interval: number;
    /** The number of requests in sequence without an answer before the peer is dead. */
    retries: number;
};

/** The IKEv2 identity that the peer must have (RFC 7296, section 3.5). The certificate of the peer must contain it (RFC 4945, section 3.1). Write one of the four fields. */
export type IpsecIdentity =
    | {
          /** The attributes that the subject of the certificate must contain, each with the same value. Write them as RFC 4514 writes a name: `CN=branch-1,O=Example` (ID_DER_ASN1_DN, RFC 4945, section 3.1.5). */
          distinguished_name: string;
          fqdn?: never;
          email?: never;
          address?: never;
      }
    | {
          /** A domain name that the certificate contains as a `dNSName` in its subject alternative names (ID_FQDN, RFC 4945, section 3.1.2). */
          fqdn: string;
          distinguished_name?: never;
          email?: never;
          address?: never;
      }
    | {
          /** An email address that the certificate contains as an `rfc822Name` in its subject alternative names (ID_RFC822_ADDR, RFC 4945, section 3.1.3). */
          email: string;
          distinguished_name?: never;
          fqdn?: never;
          address?: never;
      }
    | {
          /** An IP address that the certificate contains as an `iPAddress` in its subject alternative names (ID_IPV4_ADDR or ID_IPV6_ADDR, RFC 4945, section 3.1.1). */
          address: IP;
          distinguished_name?: never;
          fqdn?: never;
          email?: never;
      };

/** How each end shows its identity (RFC 7296, section 2.15). Each end uses a key that the two ends have, or a certificate from a CA that the far end trusts. `Identity` is the type of `remote_identity`. It is `never` for a tunnel that cannot have this field at this time. */
export type IpsecAuthentication<C extends string, Identity = IpsecIdentity> =
    | {
          /** The key that the two ends have. */
          pre_shared_key: Secret;
          certificate?: never;
          ca_certificate?: never;
          remote_identity?: never;
      }
    | {
          /** The certificate of this end: one of `system.certificates`, with its private key. The device signs with it, and sends it to the peer (RFC 7296, section 3.6). */
          certificate: C;
          /** The CA that signed the certificate of the peer: one of `system.certificates`, without its private key. Without `remote_identity`, the device accepts all certificates that this CA signed. Thus use a CA that signs only the certificates of your tunnel ends. */
          ca_certificate: C;
          /** The identity that the peer must have. The device accepts only a certificate that `ca_certificate` signed and that contains this identity. The default is all certificates that the CA signed. */
          remote_identity?: Identity;
          pre_shared_key?: never;
      };

/** The settings that all IPsec tunnels to one peer have, route-based or policy-based: the endpoints and the algorithms of the SAs. The two endpoints are of the same family. IKEv2 (RFC 7296) authenticates the peer with a key that the two ends have, or with certificates. `presets.ipsec_rfc8247` contains IKE algorithms that all IKEv2 peers have. */
export type IpsecTunnel<C extends string = string, Identity = IpsecIdentity> = {
    /** The tunnel endpoint on this device, with or without its length. */
    local_address: HostAddress;
    /** The tunnel endpoint at the far end. */
    remote_address: IP;
    /** The algorithms and the lifetime of the IKE SA. */
    ike: IpsecIke;
    /** The algorithms and the lifetime of the ESP SA. */
    esp: IpsecEsp;
} & IpsecAuthentication<C, Identity>;

/** A route-based IPsec tunnel (RFC 4301) to one peer. ESP encrypts the traffic that the device routes into the interface. Thus BGP or OSPF can run through the tunnel. The tunnel transmits IPv4. It also transmits IPv6 if one of its `addresses` is IPv6. For a tunnel without an interface, use `firewall.ipsec`. */
export type Ipsec<C extends string = string, Vrf extends string = string> = Pick<Base<never>, "description" | "addresses"> &
    IpsecTunnel<C> & {
        /** The VRF that the interface of the tunnel routes in, from `routing.vrfs`. It is for the addresses of the interface and the routes through it. IKE and ESP continue to go out from `local_address`, in the table that contains it. The default is the main routing table. */
        vrf?: Vrf;
        /** The device sends a request to a peer that sends no packets. If the peer is dead, the tunnel goes down. With `false`, the device does not send these requests. The default is the default of the device. */
        liveness_check?: false | IpsecLivenessCheck;
        /** NAT traversal (RFC 7296, section 2.23). When IKE finds a NAT between the ends, the two ends put ESP in UDP on port 4500 (RFC 3948). The end behind the NAT sends keepalives, and thus the NAT keeps its mapping. With `always`, ESP is in UDP also when there is no NAT. If the path discards ESP, use `always`. Without this field, ESP is in UDP only when IKE finds a NAT. */
        nat_traversal?: "always";
        /** The number of seconds between the NAT-keepalive packets (RFC 3948, section 2.3) that this end sends while it is behind a NAT. It is an integer above 0. If the NAT removes an idle mapping before the default interval of the device, use a lower value. The default is the default of the device. */
        nat_keepalive?: number;
    };

/** A host and a UDP port, `host:port`, for example `203.0.113.10:51820` or `vpn.example.net:51820`. */
export type Endpoint = `${string}:${number}`;

/** One peer of a WireGuard interface. */
export type WireGuardPeer = {
    /** The name of the peer. */
    name: string;
    /** The public key of the peer. A public key is not a secret. */
    public_key: string;
    /** The addresses that the peer can send from. The device sends the traffic for these addresses to this peer. */
    allowed_addresses: readonly Prefix[];
    /** The `host:port` of the peer. If this device connects to the peer, write this field. Without this field, the peer connects to this device. */
    endpoint?: Endpoint;
    /** The number of seconds between keepalives, for a peer behind NAT. The default is none. */
    keepalive?: number;
    /** The prefixes that a generated client config sends into the tunnel. This field changes no setting on this device. */
    client_allowed_addresses?: readonly Prefix[];
};

/** A WireGuard interface. */
export type WireGuard<Vrf extends string, Table extends string = string> = Base<Vrf> & {
    /** The UDP port that the peers connect to. */
    listen_port: number;
    /** The table that routes the packets of the tunnel to its peers, from `routing.tables`. Use a table that goes out through one uplink only. Then the tunnel does not move to a different uplink. The default is the main routing table. */
    routing_table?: Table;
    /** The address that clients connect to, with or without its length. Generated client configs use it. */
    endpoint?: HostAddress;
    /** The private key of this interface. The device calculates the public key from it. */
    private_key: Secret;
    /** The peers that can connect. */
    peers?: readonly WireGuardPeer[];
};

/** A layer 2 bridge between VLAN interfaces, each with a different VLAN. A frame that comes in on one member goes out on a different member with the tag of that member. The forward chain of the firewall filters the traffic across the bridge, but the firewall does not route that traffic. At this time, only FortiOS can have a bridge. */
export type Bridge<VlanInterface extends string, Vrf extends string> = Omit<Base<Vrf>, "description" | "urpf"> & {
    /** The function of the bridge. On FortiOS, a bridge is a forward domain, and it has no field for this text. Thus the description is only documentation there. */
    description?: string;
    /** The VLAN interfaces that the bridge joins, from `interfaces.vlan_interface`. Write two or more, and put each one in one bridge only. These interfaces have no addresses. */
    member_interfaces: readonly VlanInterface[];
};

/** An IPv6 prefix that a PPPoE client gets from its server (DHCPv6 prefix delegation, RFC 9915), as a home router does (RFC 7084). The router gives a /64 of the prefix to each of `interfaces`. Thus a delegated /64 is enough for one interface only. */
export type ClientPrefixDelegation<I extends string> = {
    /**
     * The prefix that the router writes in its request, with its length, such as `2001:db8:100:a500::/56`. This is a prefix hint (RFC 9915, section 18.2.1). The server can give this prefix if it is free, or it can give a different prefix. The router accepts the prefix that it gets. Do not write `prefix_length` together with this field, because the prefix contains a length.
     *
     * A router that has a prefix writes that prefix in its next request. Thus a new hint has an effect only when the router next sends a request for a new prefix. Without `prefix` and `prefix_length`, the request does not contain a hint.
     */
    prefix?: Prefix;
    /** The length of the prefix that the router writes in its request, such as 56. This is a prefix-length hint (RFC 8168). The prefix must contain a /64 for each of `interfaces`. The server can give a different length, and the router accepts it. If you want a specified prefix, write `prefix` as an alternative. Without this field, the request does not contain a length. */
    prefix_length?: number;
    /** The ports and interfaces that each get a /64 of the delegated prefix. The value is the last 64 bits of the router address in that /64, such as `{ home: "::1" }`. It cannot be `::`. An interface with `ipv6_ra` announces its /64, and thus its hosts make addresses from it. Each interface routes in the VRF of the session, and gets a prefix from one client only. */
    interfaces: Named<I, IPv6>;
};

/**
 * A PPPoE client (RFC 2516). The router opens a session through `interface` to the PPPoE server of its provider, with `user` and `password`. The server gives the session its IPv4 address (IPCP, RFC 1332), and thus the session has no `addresses`. The router uses `system.dns`, and not the resolvers that the server gives.
 *
 * A route through the session, such as the default route, is a static route with `interface`. A source NAT rule matches the session with `out_interface`.
 */
export type PppoeClient<Carrier extends string, I extends string, Vrf extends string = string> = {
    /** The port, LAG, or VLAN interface that the session runs on, to the provider. It must be a routed interface, and it cannot be a member of a LAG. It has no address for the session. */
    interface: Carrier;
    /** The function of the link, such as the provider and the circuit ID. */
    description?: string;
    /** The user name for the login, from the provider. */
    user: string;
    /** The password for the login. */
    password: Secret;
    /** The service name that the router writes in its request (RFC 2516). A server with a different name does not answer. Without this field, all servers answer. */
    service_name?: string;
    /** The size of the largest packet of the session, from 576 to 1492 bytes. RFC 2516 gives this maximum. Without this field, the platform negotiates the size with the server. */
    mtu?: number;
    /** Get an IPv6 prefix from the server through the session. The default is no IPv6 prefix. */
    prefix_delegation?: ClientPrefixDelegation<I>;
    /** Make an IPv6 address on the session from the /64 that the server announces in its router advertisements (SLAAC, RFC 4862). The router also uses the default route from these advertisements, as a host does (RFC 4861). A change has an effect when the session starts again. The default is no IPv6 address on the session. */
    slaac?: true;
    /** The VRF that the session routes in, from `routing.vrfs`. Use it, for example, to isolate the internet of a provider from the main routing table. The address of the session is in this VRF, and a route through the session has the same `vrf`. The default is the main routing table. */
    vrf?: Vrf;
};

/**
 * The ports and interfaces, by type. The key of each one is its name. Two interfaces cannot have the same name, and an interface cannot have the name of a port. The key of a port is `<type>-<number>` from the model.
 *
 * The type parameters are the names that the device declares:
 *
 * - `Ethernet`: the ports
 * - `L`: the LAGs
 * - `VI`: the VLAN interfaces
 * - `T`: the other interfaces
 * - `V`: the VLANs
 * - `F`: the VRFs
 * - `Table`: the routing tables
 * - `Certificate`: the certificates
 * - `S`: the schedulers
 * - `I`: all ports and interfaces
 */
export type Interfaces<
    Ethernet,
    L extends string,
    VI extends string,
    T extends string,
    V extends string,
    F extends string,
    Table extends string = string,
    Certificate extends string = string,
    I extends string = string,
    S extends string = string,
> = {
    /** The ports of the device. The key is `<type>-<number>` from the model, such as `sfp-4`. Circuit disables a port that is not in the list. */
    ethernet?: Ethernet;
    /** The link aggregations, by name. Each member port gives this name in `in_lag`. */
    lag?: Named<L, Lag<V, F, S>>;
    /** The layer 3 interfaces on a VLAN, by name. Each one gives its VLAN in `vlan`. */
    vlan_interface?: Named<VI, VlanInterface<V, F, S>>;
    /** The layer 2 bridges between VLAN interfaces, by name. */
    bridge?: Named<T, Bridge<NoInfer<VI>, F>>;
    /** The loopback interfaces, by name. They are always up, and they are not on a link. */
    loopback?: Named<T, Loopback<F>>;
    /** The GRE tunnels, by name. */
    gre?: Named<T, Gre<F>>;
    /** The VXLANs, by name. A VXLAN is a point-to-point tunnel, or a segment that is a port of a VLAN. BGP EVPN finds the far VTEPs of a segment. */
    vxlan?: Named<T, Vxlan<F> | EvpnVxlan<V>>;
    /** The route-based IPsec tunnels, by name. */
    ipsec?: Named<T, Ipsec<Certificate, F>>;
    /** The WireGuard interfaces, by name. */
    wireguard?: Named<T, WireGuard<F, Table>>;
    /** The EoIP tunnels (Ethernet-over-IP), by name. Each one can be a member of a LAG with `in_lag`. */
    eoip?: Named<T, Eoip<NoInfer<L>, F>>;
    /** The Ethernet pseudowires to other PEs, by name. Each one is a port in its VLANs. */
    pseudowire?: Named<T, Pseudowire<V>>;
    /** The PPPoE clients, by name. Each one is a session to a provider through a port, a LAG, or a VLAN interface. */
    pppoe_client?: Named<T, PppoeClient<NoInfer<(keyof Ethernet & string) | L | VI>, I, F>>;
};
