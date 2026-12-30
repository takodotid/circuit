import type { Family, HostAddress, IP, IPv4, Named, OneOrMore, Ordered, Prefix } from "./common";
import type { IpsecTunnel } from "./interfaces";

/** An IP protocol. In an IPv6 rule, `icmp` is ICMPv6. */
export type Protocol = "tcp" | "udp" | "icmp" | "gre" | "esp" | "ah" | "ospf" | "vrrp";

/** The state that connection tracking gives to a packet. */
export type ConnectionState = "new" | "established" | "related" | "untracked" | "invalid";

/** The ports from `min` to `max`. The range includes the two ports. */
export type PortRange = {
    /** The first port, 0 to 65535. */
    min: number;
    /** The last port, 0 to 65535. It cannot be less than `min`. */
    max: number;
};

/** A port, a range of ports, or a list of them. */
export type Ports = number | PortRange | readonly (number | PortRange)[];

/** A flag in the TCP header. */
export type TcpFlag = "fin" | "syn" | "rst" | "psh" | "ack" | "urg";

/**
 * The conditions on a packet. The packet must match all of them. If a rule has addresses of one family, the rule applies only to that family.
 *
 * - `I` is the ports and interfaces of the device.
 * - `AS` is the address sets of the device.
 * - `IS` is the interface sets of the device.
 *
 * `src`, `dst`, `in_interface`, and `out_interface` accept a list. An interface set is equivalent to a list of its interfaces. If the platform does not have lists, Circuit writes one rule for each combination.
 *
 * The sequence of the combinations is `in_interface`, `out_interface`, `src`, and then `dst`. A packet cannot have a `src` and a `dst` of different families, thus Circuit does not write that combination. If there is no other combination, the rule is an error.
 */
export type FilterMatch<I extends string, AS extends string, IS extends string> = {
    /** The address family of the packet. */
    family?: Family;
    /** The IP protocol: a name, or a number from 0 to 255. The numbers are the IANA protocol numbers, for example 41 for IPv6 in IPv4. If the protocol has a name, write the name: `tcp`, not 6. */
    protocol?: Protocol | number;
    /** The source address or prefix. In a list, one match is enough. */
    src?: OneOrMore<Prefix>;
    /** The destination address or prefix. In a list, one match is enough. */
    dst?: OneOrMore<Prefix>;
    /** The address set that contains the source, from `firewall.address_sets`. */
    src_address_set?: AS;
    /** The address set that contains the destination, from `firewall.address_sets`. */
    dst_address_set?: AS;
    /** The source port, for TCP and UDP only. In a list, one match is enough. */
    src_port?: Ports;
    /** The destination port, for TCP and UDP only. In a list, one match is enough. */
    dst_port?: Ports;
    /** The port or interface that receives the packet. In a list, one match is enough. */
    in_interface?: OneOrMore<I>;
    /** The port or interface that sends the packet. In a list, one match is enough. */
    out_interface?: OneOrMore<I>;
    /** The interface set that contains the ingress interface of the packet, from `firewall.interface_sets`. Do not write it together with `in_interface`. */
    in_interface_set?: IS;
    /** The interface set that contains the egress interface of the packet, from `firewall.interface_sets`. Do not write it together with `out_interface`. */
    out_interface_set?: IS;
    /** The states of connection tracking. One match is enough. */
    connection_state?: readonly ConnectionState[];
    /**
     * The translation of the connection. One match is enough. The default is all connections.
     *
     * - `dstnat`: the device translated the destination, for example to a port that a host opened with UPnP.
     * - `srcnat`: the device translated the source.
     */
    connection_nat_state?: readonly ("srcnat" | "dstnat")[];
    /** The TCP flags that must be on, and the flags that must be off. */
    tcp_flags?: {
        /** The flags that must be on. */
        set?: readonly TcpFlag[];
        /** The flags that must be off. */
        unset?: readonly TcpFlag[];
    };
};

/** The traffic that a flood limit counts. It has the fields of a filter match for the ingress interface, the addresses, and the protocol. */
export type FloodMatch<I extends string, AS extends string, IS extends string> = Pick<
    FilterMatch<I, AS, IS>,
    "protocol" | "src" | "dst" | "src_address_set" | "dst_address_set" | "in_interface" | "in_interface_set"
>;

/** The action for the traffic above a limit. For each action, the device also logs the traffic. */
export type FloodAction =
    | {
          /** Let the traffic through. */
          then: "log";
      }
    | {
          /** Discard the traffic. */
          then: "drop";
          /** The time for which the device also discards all traffic from the source address. It is an integer in minutes, 1 or more. */
          block_source_minutes?: number;
      };

/** A limit in packets for each second. */
export type FloodRate = FloodAction & {
    /** The number of packets for each second. It is an integer, 1 or more. */
    pps: number;
};

/** A limit in new sessions for each second. */
export type FloodSessionRate = FloodAction & {
    /** The number of new sessions for each second. It is an integer, 1 or more. */
    per_second: number;
};

/** A limit on the sessions that are open at the same time. */
export type FloodSessions = FloodAction & {
    /** The number of sessions that are open at the same time. It is an integer, 1 or more. */
    max: number;
};

/** The limits on the traffic that one address sends or receives. The device counts the traffic of each address independently. If the traffic is above a limit, the device does the action in `then`. If you do not write a limit, the device does not count that traffic. */
export type FloodLimits = {
    /** The limit on TCP SYNs to one destination, for each second. With `syn_proxy`, the device replies to each SYN. The connection goes to the destination only after its handshake is complete. */
    tcp_syn?: (FloodAction | { then: "syn_proxy" }) & { pps: number };
    /** The limit on UDP packets to one destination, for each second. */
    udp?: FloodRate;
    /** The limit on ICMP packets to one destination, for each second. */
    icmp?: FloodRate;
    /** The limit on SCTP packets to one destination, for each second. */
    sctp?: FloodRate;
    /** The limit on open sessions to one destination, for all protocols together. */
    sessions_to_destination?: FloodSessions;
    /** The limit on open TCP sessions to one destination. */
    tcp_sessions_to_destination?: FloodSessions;
    /** The limit on open UDP sessions to one destination. */
    udp_sessions_to_destination?: FloodSessions;
    /** The limit on open ICMP sessions to one destination. */
    icmp_sessions_to_destination?: FloodSessions;
    /** The limit on open SCTP sessions to one destination. */
    sctp_sessions_to_destination?: FloodSessions;
    /** The limit on TCP SYNs from one source, for each second. A port scan is an example of this traffic. */
    tcp_syn_from_source?: FloodRate;
    /** The limit on new UDP sessions from one source, for each second. */
    new_udp_sessions_from_source?: FloodSessionRate;
    /** The limit on new ICMP sessions from one source, for each second. A ping to many addresses is an example of this traffic. */
    new_icmp_sessions_from_source?: FloodSessionRate;
    /** The limit on new SCTP sessions from one source, for each second. */
    new_sctp_sessions_from_source?: FloodSessionRate;
    /** The limit on open sessions from one source, for all protocols together. */
    sessions_from_source?: FloodSessions;
    /** The limit on open TCP sessions from one source. */
    tcp_sessions_from_source?: FloodSessions;
    /** The limit on open UDP sessions from one source. */
    udp_sessions_from_source?: FloodSessions;
    /** The limit on open ICMP sessions from one source. */
    icmp_sessions_from_source?: FloodSessions;
    /** The limit on open SCTP sessions from one source. */
    sctp_sessions_from_source?: FloodSessions;
};

/** The flood limits for the traffic that matches `if`: `{ if: { dst: "198.51.100.0/24" }, limits: { udp: { pps: 20000, then: "drop" } } }`. */
export type FloodLimitRule<I extends string, AS extends string, IS extends string> = {
    /** The text that the device shows with the rule. */
    description?: string;
    /** The traffic that the limits count. The default is all traffic. */
    if?: FloodMatch<I, AS, IS>;
    /** The limits. Each limit is for one type of traffic. */
    limits: FloodLimits;
};

/** One firewall rule. The condition comes first: `{ if: { protocol: "icmp" }, then: "accept" }`. If you do not write `if`, the rule applies to all packets. */
export type FilterRule<I extends string, AS extends string, IS extends string> = {
    /** The text that the device shows with the rule. */
    description?: string;
    /** The packets that the rule applies to. The default is all packets. */
    if?: FilterMatch<I, AS, IS>;
    /** The action for a packet that matches. `reject` sends a reply to the sender, and `drop` does not. */
    then: "accept" | "drop" | "reject";
    /** Send the other packets of an accepted flow through the fast path. Those packets then skip the remaining rules. */
    fast_path?: true;
};

/** Rules in sequence. The first rule that matches a packet sets the action. If no rule matches a packet, the packet gets `default_action`. */
export type Chain<I extends string, AS extends string, IS extends string> = {
    /** The action for a packet that no rule matches. The default is `accept`. */
    default_action?: "accept" | "drop";
    /** The rules in sequence. The device checks the rules from the first to the last. Write the full list in one location. To put rules from other files in the list, use `merge`. */
    rules?: Ordered<FilterRule<I, AS, IS>>;
};

/** One address translation. The condition comes first: `{ if: { src: "10.0.0.0/24", out_interface_set: "uplinks" }, then: "snat", to_address: "192.0.2.1" }`. If you do not write `if`, the rule applies to all packets. */
export type NatRule<I extends string, AS extends string, IS extends string> = {
    /** The text that the device shows with the rule. */
    description?: string;
    /** The packets that the rule translates. The default is all packets. */
    if?: FilterMatch<I, AS, IS>;
} & (
    | {
          /** `masquerade` changes the source to the address of the egress interface. */
          then: "masquerade";
      }
    | {
          /** `snat` changes the source, and `dnat` changes the destination. */
          then: "snat" | "dnat";
          /** The new address, with or without its length. */
          to_address: HostAddress;
          /** The new port. If you do not write it, the port does not change. */
          to_port?: number;
      }
    | {
          /** `snat` with a pool lets many subscribers use a small number of IPv4 addresses. This is carrier-grade NAT. Use it only for source NAT. */
          then: "snat";
          /** The IPv4 addresses that replace the addresses of the subscribers in `if.src`. Write one prefix, without bits after its length. A different pool cannot contain these addresses. Each subscriber gets one address of the pool, and blocks of TCP and UDP ports on it. */
          to_pool: `${IPv4}/${number}`;
          /**
           * With `deterministic`, the address and the ports of a subscriber do not change (RFC 7422). To find the subscriber, use `circuit nat lookup`.
           *
           * - `if.src` is one IPv4 prefix. Each subscriber in it always gets the same pool address and the same block of ports.
           * - Each pool address has the same number of subscribers. For example, a /22 on a /27 gives 32 subscribers to each address.
           * - The blocks are in the sequence of the addresses, and start at port 1024.
           * - Traffic of other protocols, such as ICMP, gets the same pool address.
           */
          port_allocation: "deterministic";
          /** The number of ports in the block of each subscriber. Multiply it by the number of subscribers on one pool address. The result must fit in the ports from 1024 to 65535. For example, with 32 subscribers, the maximum is 2016 ports for each subscriber. */
          port_set_size: number;
          port_sets_per_subscriber?: never;
          port_set_timeout?: never;
      }
    | {
          /**
           * `nat64` translates IPv6 packets to IPv4 (RFC 6146). Thus hosts that have only IPv6 can connect to IPv4 servers. Use it only for source NAT.
           *
           * `if.dst` is the NAT64 prefix, such as the well-known `64:ff9b::/96`. It is one prefix with a length of /32, /40, /48, /56, /64, or /96. Each address in the prefix contains an IPv4 address (RFC 6052). For a /96, the IPv4 address is in the last 32 bits.
           *
           * The device sends the packet to that IPv4 address, with `to_address` as the source. `services.dns64` gives these IPv6 addresses to hosts.
           */
          then: "nat64";
          /** The IPv4 source address of the translated packets. All hosts use the ports of this address together. */
          to_address: IPv4;
      }
    | {
          /**
           * A pool lets many subscribers use a small number of IPv4 addresses. Use it only for source NAT.
           *
           * - `snat` is for IPv4 subscribers. This is carrier-grade NAT.
           * - `nat64` is for the IPv6 subscribers that the device translates (the IPv4 address pool in RFC 6146).
           */
          then: "snat" | "nat64";
          /** The IPv4 addresses that replace the addresses of the subscribers in `if.src`. Write one prefix, without bits after its length. A different pool cannot contain these addresses. Each subscriber gets one address of the pool, and blocks of TCP and UDP ports on it. */
          to_pool: `${IPv4}/${number}`;
          /**
           * With `dynamic`, the device gives a block of ports to a subscriber only when the subscriber needs it (the port range allocation of RFC 8512). After the last connection of the block ends, the device waits for `port_set_timeout` seconds. Then it removes the block from the subscriber.
           *
           * The device logs each block when it gives the block and when it removes the block. The log message contains the subscriber, the pool address, and the ports. Only this log can show the subscriber of an address and a port. Thus send the log to a `monitoring.syslog` collector.
           */
          port_allocation: "dynamic";
          /** The number of ports in each block. */
          port_set_size: number;
          /** The maximum number of blocks that one subscriber can have at the same time. This number multiplied by `port_set_size` is the port limit of the subscriber (RFC 6888, REQ-4). The port limit must fit in the ports from 1024 to 65535. */
          port_sets_per_subscriber: number;
          /** The time that a subscriber keeps a block without a connection, in seconds (`port-set-timeout` in RFC 8512). During this time, new connections use the same address and ports, without a new log message. The default is the default time of the device. */
          port_set_timeout?: number;
      }
);

/** One TCP MSS clamp. The condition comes first: `{ if: { out_interface: "tunnel-01" }, mss: "path_mtu" }`. The device changes the maximum segment size in each TCP SYN that it routes. Thus the packets of the connection fit a link with a smaller MTU on the path. If you do not write `if`, the rule applies to all SYNs that the device routes. */
export type TcpMssRule<I extends string, AS extends string, IS extends string> = {
    /** The text that the device shows with the rule. */
    description?: string;
    /** The SYNs that the rule changes. The default is all SYNs that the device routes. */
    if?: Omit<FilterMatch<I, AS, IS>, "protocol" | "tcp_flags" | "connection_state">;
    /** The maximum MSS, 536 to 65495 bytes. If the MSS in the SYN is higher, the device replaces it with this value. `path_mtu` is the MTU of the egress interface, minus the IP and TCP headers. */
    mss: number | "path_mtu";
};

/** The connection-tracking helpers, which rewrite the payload of a protocol, such as the addresses in an FTP session. The device uses only the helpers in your list. */
export type Helper = "ftp" | "tftp" | "sip" | "h323" | "pptp" | "rtsp" | "irc";

/** The traffic between two prefixes of one family, in the two directions. It is one entry of the security policy database in RFC 4301, for all protocols and ports. */
export type TrafficSelector = {
    /** The local prefix, which contains the hosts behind this end. */
    local_prefix: Prefix;
    /** The remote prefix, which is behind the peer. */
    remote_prefix: Prefix;
};

/**
 * A policy-based IPsec tunnel (RFC 4301) to one peer, without an interface.
 *
 * The device encrypts the traffic from a `local_prefix` to its `remote_prefix` with ESP, and sends it to the peer. The route of the traffic has no effect on this. The traffic from the peer comes back in the same tunnel.
 *
 * IKEv2 (RFC 7296) authenticates the peer, and negotiates the traffic selectors with it. The two ends write the same selectors, and each end writes them from its side.
 */
export type PolicyIpsec<C extends string = string> = {
    /** The text that the device shows with the tunnel. */
    description?: string;
    /** The traffic that goes through the tunnel, as the traffic selectors of RFC 7296. Two tunnels of a device cannot have the same traffic. Do not include the address that Circuit connects to. If you include it and the tunnel stops, Circuit cannot connect to the device. */
    traffic_selectors: readonly TrafficSelector[];
    /** `false` disables the liveness checks (RFC 7296 §2.4). If the peer sends no packets, the device then does not check if the peer is dead. If you do not write this field, the device uses its default checks. */
    liveness_check?: false;
} & IpsecTunnel<C, never>;

/**
 * The traffic that the device filters, translates, and encrypts.
 *
 * - `AS` is the names of the address sets of the device.
 * - `I` is the ports and interfaces of the device.
 * - `IS` is the names of the interface sets of the device.
 * - `C` is the certificates of the device.
 */
export type Firewall<AS extends string, I extends string, IS extends string, C extends string = string> = {
    /**
     * Groups of addresses and prefixes of the two families, by name. Rules use them in `src_address_set` and `dst_address_set`.
     *
     * The members of an `"external"` set do not come from Circuit, but for example from a system that finds DDoS attacks. Circuit makes the set empty. After that, `diff` and `apply` do not change its members. At this time, only RouterOS and FortiOS have `"external"`.
     */
    address_sets?: Named<AS, readonly (IP | Prefix)[] | "external">;
    /** Groups of ports and interfaces of the device, by name. They are equivalent to a RouterOS interface list or a FortiOS zone. Rules use them in `in_interface_set` and `out_interface_set`. Each part can add members to a set. For example, each upstream can add its interface to `uplinks`. */
    interface_sets?: Named<IS, readonly I[]>;
    /** The filters for traffic to the device (`input`), through the device (`forward`), and from the device (`output`). */
    filter?: {
        /** The filter for traffic to the device. */
        input?: Chain<I, NoInfer<AS>, NoInfer<IS>>;
        /** The filter for traffic that the device routes. */
        forward?: Chain<I, NoInfer<AS>, NoInfer<IS>>;
        /** The filter for traffic that the device sends. */
        output?: Chain<I, NoInfer<AS>, NoInfer<IS>>;
    };
    /** The translation of the source of egress traffic, and of the destination of ingress traffic. Each is a list of rules in sequence. The device checks the rules from the first to the last. */
    nat?: {
        /** The rules that change the source of egress traffic. */
        source?: Ordered<NatRule<I, NoInfer<AS>, NoInfer<IS>>>;
        /** The rules that change the destination of ingress traffic. */
        destination?: Ordered<NatRule<I, NoInfer<AS>, NoInfer<IS>>>;
    };
    /** The flood limits, which apply before all filter rules. The first rule with a match in `if` applies to the traffic. The default is no limits. At this time, only FortiOS has this field. */
    flood_limits?: Ordered<FloodLimitRule<I, NoInfer<AS>, NoInfer<IS>>>;
    /** The TCP MSS clamps for the SYNs that the device routes, for the two families. The sequence of the list has no effect. Thus each part can add its clamps, for example one for each tunnel. The default is no clamps. */
    tcp_mss?: readonly TcpMssRule<I, NoInfer<AS>, NoInfer<IS>>[];
    /** The connection-tracking helpers that the device uses. The default is no helpers. */
    conntrack_helpers?: readonly Helper[];
    /**
     * The prefixes without connection tracking, for traffic to them and from them. Thus a flood to these prefixes cannot fill the connection table. In rules, their packets have the state `untracked`. The default is connection tracking for all traffic.
     *
     * If NAT uses an address in these prefixes, connection tracking stays on for that address. This applies to the `to_address` of a source translation, and to the `to_address` or the matched `dst` of a destination translation. For each such address, Circuit writes two accept rules before the untracked rules: one for each direction. Without these rules, a reply to that address has no connection tracking, and the device does not translate it back.
     */
    untracked?: readonly Prefix[];
    /**
     * With `"drop"`, the device discards packets that do not obey the rules of their protocol. It does this before all rules, and in hardware where possible. At this time, only FortiOS has this field. The device discards these packets:
     *
     * - LAND attacks, in which the source is the same as the destination.
     * - TCP flags that no correct stack sends: SYN with FIN, FIN without ACK, or no flags.
     * - Incorrect checksums.
     * - An IPv6 source that is multicast, and a destination that is unspecified or loopback (RFC 4291).
     * - The IPv4 options that a device must discard by default as RFC 7126 recommends, and the IPv6 options that RFC 9288 recommends to discard.
     *
     * Packets that are only unusual go through, such as a SYN with data (RFC 7413) or an ICMP message in fragments. The default is the default checks of the device.
     */
    malformed?: "drop";
    /** Policy-based IPsec tunnels, by name. The device encrypts the traffic between their prefixes, as in the security policy database of RFC 4301. The route of the traffic has no effect on this. For a tunnel that is an interface, use `interfaces.ipsec`. */
    ipsec?: Named<string, PolicyIpsec<C>>;
};
