import type { Family, HostAddress, IP, IPv4, Named, OneOrMore, Ordered, Prefix } from "./common";
import type { IpsecTunnel } from "./interfaces";

/** An IP protocol. `icmp` means ICMPv6 in an IPv6 rule. */
export type Protocol = "tcp" | "udp" | "icmp" | "gre" | "esp" | "ah" | "ospf" | "vrrp";

/** The state connection tracking gives a packet. */
export type ConnectionState = "new" | "established" | "related" | "untracked" | "invalid";

/** Ports from `min` to `max`, both included. */
export type PortRange = {
    /** The first port, 0 to 65535. */
    min: number;
    /** The last port, 0 to 65535, not below `min`. */
    max: number;
};

/** A port, a range of ports, or any of several. */
export type Ports = number | PortRange | readonly (number | PortRange)[];

/** A TCP header flag. */
export type TcpFlag = "fin" | "syn" | "rst" | "psh" | "ack" | "urg";

/**
 * Conditions on a packet. All must be true. A rule with addresses of one family applies to that family only. `I` is the device's ports and interfaces, `AS` its address sets, `IS` its interface sets.
 *
 * `src`, `dst`, `in_interface`, and `out_interface` each take a list, and an interface set stands for its interfaces. If the platform has no lists, Circuit writes one rule for each combination, in this order: interfaces first (`in` before `out`), then `src`, then `dst`. A `src` and a `dst` of different families match no packet, so Circuit leaves that combination out. If no combination is left, the rule is an error.
 */
export type FilterMatch<I extends string, AS extends string, IS extends string> = {
    /** Only packets of this family. */
    family?: Family;
    /** IP protocol: a name, or for any other its number from 0 to 255 in IANA's protocol numbers, such as 41 for IPv6 in IPv4. A protocol with a name takes its name: `tcp`, not 6. */
    protocol?: Protocol | number;
    /** Source address or prefix, or any of several. */
    src?: OneOrMore<Prefix>;
    /** Destination address or prefix, or any of several. */
    dst?: OneOrMore<Prefix>;
    /** The source is in this set, from `firewall.address_sets`. */
    src_address_set?: AS;
    /** The destination is in this set, from `firewall.address_sets`. */
    dst_address_set?: AS;
    /** Source port, or any of several. TCP and UDP only. */
    src_port?: Ports;
    /** Destination port, or any of several. TCP and UDP only. */
    dst_port?: Ports;
    /** The port or interface the packet arrived on, or any of several. */
    in_interface?: OneOrMore<I>;
    /** The port or interface the packet leaves through, or any of several. */
    out_interface?: OneOrMore<I>;
    /** The packet arrived on an interface of this set, from `firewall.interface_sets`. Not with `in_interface`. */
    in_interface_set?: IS;
    /** The packet leaves through an interface of this set, from `firewall.interface_sets`. Not with `out_interface`. */
    out_interface_set?: IS;
    /** The connection tracking state, any of these. */
    connection_state?: readonly ConnectionState[];
    /** How the connection was translated, any of these. `dstnat` is a connection whose destination was translated, such as to a port a host opened with UPnP. `srcnat` is one whose source was translated. Any connection when absent. */
    connection_nat_state?: readonly ("srcnat" | "dstnat")[];
    /** TCP flags that must be set, and flags that must not be. */
    tcp_flags?: {
        /** Flags that must be set. */
        set?: readonly TcpFlag[];
        /** Flags that must not be set. */
        unset?: readonly TcpFlag[];
    };
};

/** The traffic a flood limit counts: a filter rule's match, by where it arrives, its addresses, and its protocol. */
export type FloodMatch<I extends string, AS extends string, IS extends string> = Pick<
    FilterMatch<I, AS, IS>,
    "protocol" | "src" | "dst" | "src_address_set" | "dst_address_set" | "in_interface" | "in_interface_set"
>;

/** What happens to the traffic past a limit. The device logs it either way. */
export type FloodAction =
    | {
          /** Let it through. */
          then: "log";
      }
    | {
          /** Drop it. */
          then: "drop";
          /** Also drop everything from the source address for this many minutes. */
          block_source_minutes?: number;
      };

/** A limit in packets per second. */
export type FloodRate = FloodAction & {
    /** Packets per second. */
    pps: number;
};

/** A limit in new sessions per second. */
export type FloodSessionRate = FloodAction & {
    /** New sessions per second. */
    per_second: number;
};

/** A limit on sessions open at once. */
export type FloodSessions = FloodAction & {
    /** Sessions open at once. */
    max: number;
};

/**
 * Limits on what one address sends or receives, each counted for every address on its own. What passes a limit is logged or dropped, as its `then` says. A limit left out counts nothing.
 */
export type FloodLimits = {
    /** TCP SYNs per second to one destination. `syn_proxy` answers each SYN itself, and lets a connection through to the destination once its handshake completes. */
    tcp_syn?: (FloodAction | { then: "syn_proxy" }) & { pps: number };
    /** UDP packets per second to one destination. */
    udp?: FloodRate;
    /** ICMP packets per second to one destination. */
    icmp?: FloodRate;
    /** SCTP packets per second to one destination. */
    sctp?: FloodRate;
    /** Sessions of any protocol open at once to one destination. */
    sessions_to_destination?: FloodSessions;
    /** TCP sessions open at once to one destination. */
    tcp_sessions_to_destination?: FloodSessions;
    /** UDP sessions open at once to one destination. */
    udp_sessions_to_destination?: FloodSessions;
    /** ICMP sessions open at once to one destination. */
    icmp_sessions_to_destination?: FloodSessions;
    /** SCTP sessions open at once to one destination. */
    sctp_sessions_to_destination?: FloodSessions;
    /** TCP SYNs per second from one source, such as a port scan. */
    tcp_syn_from_source?: FloodRate;
    /** New UDP sessions per second from one source. */
    new_udp_sessions_from_source?: FloodSessionRate;
    /** New ICMP sessions per second from one source, such as a ping sweep. */
    new_icmp_sessions_from_source?: FloodSessionRate;
    /** New SCTP sessions per second from one source. */
    new_sctp_sessions_from_source?: FloodSessionRate;
    /** Sessions of any protocol open at once from one source. */
    sessions_from_source?: FloodSessions;
    /** TCP sessions open at once from one source. */
    tcp_sessions_from_source?: FloodSessions;
    /** UDP sessions open at once from one source. */
    udp_sessions_from_source?: FloodSessions;
    /** ICMP sessions open at once from one source. */
    icmp_sessions_from_source?: FloodSessions;
    /** SCTP sessions open at once from one source. */
    sctp_sessions_from_source?: FloodSessions;
};

/** Flood limits for the traffic that matches `if`: `{ if: { dst: "198.51.100.0/24" }, limits: { udp: { pps: 20000, then: "drop" } } }`. */
export type FloodLimitRule<I extends string, AS extends string, IS extends string> = {
    /** Shown beside the rule on the device. */
    description?: string;
    /** Which traffic the limits count. All of it when absent. */
    if?: FloodMatch<I, AS, IS>;
    limits: FloodLimits;
};

/**
 * One firewall rule, with the condition first: `{ if: { protocol: "icmp" }, then: "accept" }`. Without `if`, it applies to every packet.
 */
export type FilterRule<I extends string, AS extends string, IS extends string> = {
    /** Shown beside the rule on the device. */
    description?: string;
    /** Which packets the rule applies to. Every packet when absent. */
    if?: FilterMatch<I, AS, IS>;
    /** What happens to a matching packet. `reject` answers the sender, `drop` does not. */
    then: "accept" | "drop" | "reject";
    /** Send the rest of an accepted flow through the fast path, so it skips the remaining rules. */
    fast_path?: true;
};

/** Rules in order. The first rule that matches decides. A packet that no rule matches gets `default_action`. */
export type Chain<I extends string, AS extends string, IS extends string> = {
    /** What happens to a packet no rule matched. Accept when absent. */
    default_action?: "accept" | "drop";
    /** Rules in order. The first rule runs first. Write the list whole, in one place, and use `merge` to place rules from other files in it. */
    rules?: Ordered<FilterRule<I, AS, IS>>;
};

/**
 * One address translation, with the condition first: `{ if: { src: "10.0.0.0/24", out_interface_set: "uplinks" }, then: "snat", to_address: "192.0.2.1" }`. Without `if`, it applies to every packet.
 */
export type NatRule<I extends string, AS extends string, IS extends string> = {
    /** Shown beside the rule on the device. */
    description?: string;
    /** Which packets are translated. Every packet when absent. */
    if?: FilterMatch<I, AS, IS>;
} & (
    | {
          /** `masquerade` rewrites the source to the address of the outgoing interface. */
          then: "masquerade";
      }
    | {
          /** `snat` rewrites the source, `dnat` the destination. */
          then: "snat" | "dnat";
          /** The address to rewrite to, alone or with its length. */
          to_address: HostAddress;
          /** The port to rewrite to. Unchanged when absent. */
          to_port?: number;
      }
    | {
          /** `snat` to a pool shares IPv4 addresses among subscribers, as carrier-grade NAT does. Source NAT only. */
          then: "snat";
          /** The IPv4 addresses the subscribers in `if.src` leave as. Each subscriber leaves as one pool address, with blocks of TCP and UDP ports of its own. */
          to_pool: `${IPv4}/${number}`;
          /**
           * `deterministic`: each subscriber of `if.src`, one IPv4 prefix, always leaves as the same pool address with the same block of ports (RFC 7422). Each pool address takes the same number of subscribers: a /22 on a /27 is 32 on each. The blocks go in address order from port 1024. Other protocols, such as ICMP, leave as the same address. `circuit nat lookup` finds the subscriber.
           */
          port_allocation: "deterministic";
          /** The ports in each subscriber's block. The subscribers on one pool address times this must fit in the ports from 1024 to 65535: 32 subscribers take 2016 ports each at most. */
          port_set_size: number;
          port_sets_per_subscriber?: never;
          port_set_timeout?: never;
      }
    | {
          /**
           * `nat64` translates IPv6 packets to IPv4 (RFC 6146), so hosts with IPv6 alone reach IPv4 servers. `if.dst` is the NAT64 prefix, such as the well-known `64:ff9b::/96`. A packet to an address in it goes to the IPv4 address embedded there (RFC 6052), the last 32 bits after a /96, and leaves from `to_address`. Source NAT only. `services.dns64` gives hosts these addresses.
           */
          then: "nat64";
          /** The IPv4 address translated packets leave from. Every host shares its ports. */
          to_address: IPv4;
      }
    | {
          /** `snat` to a pool shares IPv4 addresses among subscribers, as carrier-grade NAT does. `nat64` does the same for the IPv6 subscribers it translates (RFC 6146's IPv4 address pool). Source NAT only. */
          then: "snat" | "nat64";
          /** The IPv4 addresses the subscribers in `if.src` leave as. Each subscriber leaves as one pool address, with blocks of TCP and UDP ports of its own. */
          to_pool: `${IPv4}/${number}`;
          /**
           * `dynamic`: the device gives a subscriber a block of ports when it needs one (RFC 8512's port range allocation). It takes the block back `port_set_timeout` seconds after the block's last connection ends. It logs each block it gives and takes back, with the subscriber, pool address, and ports. Only that log finds the subscriber behind an address and port, so send it to a `monitoring.syslog` collector.
           */
          port_allocation: "dynamic";
          /** The ports in each block. */
          port_set_size: number;
          /** The most blocks one subscriber holds at once. Its port limit (RFC 6888, REQ-4) is this times `port_set_size`. */
          port_sets_per_subscriber: number;
          /** Seconds a subscriber keeps a block that no connection uses, RFC 8512's `port-set-timeout`. Its next connections leave from the same address and ports, with no new log line. The device's own time when absent. */
          port_set_timeout?: number;
      }
);

/**
 * One TCP MSS clamp, with the condition first: `{ if: { out_interface: "tunnel-01" }, mss: "path_mtu" }`. It rewrites the maximum segment size in each TCP SYN the device routes, so the connection's packets fit a link with a smaller MTU on the path. Without `if`, it applies to every routed SYN.
 */
export type TcpMssRule<I extends string, AS extends string, IS extends string> = {
    /** Shown beside the rule on the device. */
    description?: string;
    /** Which routed SYNs are rewritten. Every routed SYN when absent. */
    if?: Omit<FilterMatch<I, AS, IS>, "protocol" | "tcp_flags" | "connection_state">;
    /** The MSS to write, in bytes, if the SYN offers more. Or `path_mtu`, which is the MTU of the interface the SYN leaves through, minus the IP and TCP headers. */
    mss: number | "path_mtu";
};

/** Connection-tracking helpers, which rewrite application payloads. Only the ones you list run. */
export type Helper = "ftp" | "tftp" | "sip" | "h323" | "pptp" | "rtsp" | "irc";

/** Traffic between two prefixes of one family, both ways: one entry of RFC 4301's security policy database, of any protocol and port. */
export type TrafficSelector = {
    /** The prefix on our side: the hosts this end protects. */
    local_prefix: Prefix;
    /** The prefix on the peer's side, behind its end of the tunnel. */
    remote_prefix: Prefix;
};

/**
 * A policy-based IPsec tunnel (RFC 4301) to one peer, with no interface. Traffic from a `local_prefix` to its `remote_prefix` leaves encrypted with ESP to the peer, whatever route it takes, and traffic back arrives the same way. IKEv2 (RFC 7296) authenticates the peer and agrees on the traffic selectors with it. Both ends write the same selectors, each from its own side.
 */
export type PolicyIpsec<C extends string = string> = {
    /** Shown beside the tunnel on the device. */
    description?: string;
    /**
     * The traffic the tunnel carries, as RFC 7296's traffic selectors. Two tunnels of a device never carry the same traffic. Keep the address Circuit connects to out of them, or a tunnel that goes down cuts Circuit off.
     */
    traffic_selectors: readonly TrafficSelector[];
    /** `false` turns liveness checks off (RFC 7296 §2.4): the device never asks a silent peer whether it is still there. The device checks as it does by default when absent. */
    liveness_check?: false;
} & IpsecTunnel<C, never>;

/** What the device filters, translates, and encrypts. `AS` is the device's address set names, `I` its ports and interfaces, `IS` its interface set names, `C` its certificates. */
export type Firewall<AS extends string, I extends string, IS extends string, C extends string = string> = {
    /**
     * Named groups of addresses and prefixes, of either family. Rules match on them with `src_address_set` and `dst_address_set`. A set written `"external"` gets its members from outside Circuit, such as a DDoS detector: Circuit makes it, empty, and diff and apply leave its members alone.
     */
    address_sets?: Named<AS, readonly (IP | Prefix)[] | "external">;
    /**
     * Named groups of the device's ports and interfaces, like a RouterOS interface list or a FortiOS zone. Rules match on them with `in_interface_set` and `out_interface_set`. Each set is a plain list, so each part can add to it, such as each upstream adding its interface to `uplinks`.
     */
    interface_sets?: Named<IS, readonly I[]>;
    /** Traffic to the device (`input`), through it (`forward`), and from it (`output`). */
    filter?: {
        /** Traffic to the device itself. */
        input?: Chain<I, NoInfer<AS>, NoInfer<IS>>;
        /** Traffic the device routes. */
        forward?: Chain<I, NoInfer<AS>, NoInfer<IS>>;
        /** Traffic the device itself sends. */
        output?: Chain<I, NoInfer<AS>, NoInfer<IS>>;
    };
    /** Source translation on the way out, and destination translation on the way in. Each is a list of rules in order. The first rule runs first. */
    nat?: {
        /** Rewrites the source of traffic on the way out. */
        source?: Ordered<NatRule<I, NoInfer<AS>, NoInfer<IS>>>;
        /** Rewrites the destination of traffic on the way in. */
        destination?: Ordered<NatRule<I, NoInfer<AS>, NoInfer<IS>>>;
    };
    /**
     * Flood limits, before any filter rule sees the traffic. Traffic takes the first rule whose `if` it matches. None when absent.
     */
    flood_limits?: Ordered<FloodLimitRule<I, NoInfer<AS>, NoInfer<IS>>>;
    /** TCP MSS clamps on routed SYNs, of both families. It is a plain list, not an ordered chain, so each part can add its own, such as one for each tunnel. None when absent. */
    tcp_mss?: readonly TcpMssRule<I, NoInfer<AS>, NoInfer<IS>>[];
    /** Connection-tracking helpers that run. None when absent. */
    conntrack_helpers?: readonly Helper[];
    /**
     * Traffic to and from these prefixes passes without connection tracking. A flood toward them can't fill the connection table, and rules see their packets in the state `untracked`. Everything is tracked when absent.
     *
     * An address in these prefixes that NAT uses stays tracked: a source translation's `to_address`, or a destination translation's `to_address` or matched `dst`. Circuit writes two accept rules for each such address, for traffic to it and from it, before the untracked rules. Without them, a reply to that address would skip tracking and never be translated back.
     */
    untracked?: readonly Prefix[];
    /**
     * `"drop"` drops packets that break their protocol's rules, before any rule sees them, in hardware where the device can. These are land attacks, where the source is the destination, and TCP flags no stack sends together: SYN with FIN, FIN without ACK, or none. Bad checksums go too. So do an IPv6 source that is multicast and a destination that is unspecified or loopback (RFC 4291). So do the IPv4 options RFC 7126 says to drop by default, and the IPv6 options RFC 9288 says to drop. A packet that is only unusual, such as a SYN with data (RFC 7413) or a fragmented ICMP message, passes. The device's own checks when absent.
     */
    malformed?: "drop";
    /** Policy-based IPsec tunnels, keyed by name: the traffic between their prefixes leaves encrypted, as RFC 4301's security policy database decides, whatever route it takes. For a tunnel that is an interface, see `interfaces.ipsec`. */
    ipsec?: Named<string, PolicyIpsec<C>>;
};
