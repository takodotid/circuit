import type { Prefix } from "./common";
import type { FilterRule, Ports } from "./firewall";
import type { IpsecIke } from "./interfaces";
import type { AsNumbers, RouteRule } from "./routing";

const bogons = {
    ipv4: {
        /** The local network ("This network"), RFC 791 and RFC 1122. */
        this_network: "0.0.0.0/8",
        /** Private use, RFC 1918. */
        private10: "10.0.0.0/8",
        /** The shared address space for carrier-grade NAT, RFC 6598. */
        shared_address_space: "100.64.0.0/10",
        /** Loopback, RFC 1122. */
        loopback: "127.0.0.0/8",
        /** Link-local, RFC 3927. */
        link_local: "169.254.0.0/16",
        /** Private use, RFC 1918. */
        private172: "172.16.0.0/12",
        /** The IETF Protocol Assignments, RFC 6890. */
        ietf_protocols: "192.0.0.0/24",
        /** Documentation, TEST-NET-1, RFC 5737. */
        documentation1: "192.0.2.0/24",
        /** Private use, RFC 1918. */
        private192: "192.168.0.0/16",
        /** Tests of performance, RFC 2544. */
        benchmarking: "198.18.0.0/15",
        /** Documentation, TEST-NET-2, RFC 5737. */
        documentation2: "198.51.100.0/24",
        /** Documentation, TEST-NET-3, RFC 5737. */
        documentation3: "203.0.113.0/24",
        /** Multicast, RFC 5771. */
        multicast: "224.0.0.0/4",
        /** Reserved, RFC 1112. */
        reserved: "240.0.0.0/4",
    },
    ipv6: {
        /** The unspecified address, RFC 4291. */
        unspecified: "::/128",
        /** Loopback, RFC 4291. */
        loopback: "::1/128",
        /** IPv4-mapped addresses, RFC 4291. */
        ipv4_mapped: "::ffff:0:0/96",
        /** Local translation between IPv4 and IPv6, RFC 8215. */
        translation_local: "64:ff9b:1::/48",
        /** Discard-only, RFC 6666. */
        discard_only: "100::/64",
        /** The Dummy IPv6 Prefix, RFC 9780. */
        dummy: "100:0:0:1::/64",
        /** Tests of performance, RFC 5180. */
        benchmarking: "2001:2::/48",
        /** Documentation, RFC 3849. */
        documentation: "2001:db8::/32",
        /** Documentation, RFC 9637. */
        documentation2: "3fff::/20",
        /** The SIDs of Segment Routing (SRv6), RFC 9602. */
        srv6_sids: "5f00::/16",
        /** The Unique-Local addresses, RFC 4193. */
        unique_local: "fc00::/7",
        /** Link-local, RFC 4291. */
        link_local: "fe80::/10",
        /** Multicast, RFC 4291. */
        multicast: "ff00::/8",
    },
} as const satisfies Record<"ipv4" | "ipv6", Record<string, Prefix>>;

const bgp_sanity: readonly RouteRule<never>[] = [
    { description: "IPv4 shorter than /8", if: { family: "ipv4", prefix_length: { max: 7 } }, then: "reject" },
    { description: "IPv4 longer than /24", if: { family: "ipv4", prefix_length: { min: 25 } }, then: "reject" },
    { description: "IPv6 shorter than /16", if: { family: "ipv6", prefix_length: { max: 15 } }, then: "reject" },
    { description: "IPv6 longer than /48", if: { family: "ipv6", prefix_length: { min: 49 } }, then: "reject" },
    { description: "RPKI invalid", if: { rpki: "invalid" }, then: "reject" },
];

const bogon_asns = [
    0,
    23456,
    { min: 64496, max: 64511 },
    { min: 64512, max: 65534 },
    65535,
    { min: 65536, max: 65551 },
    { min: 65552, max: 131071 },
    { min: 4200000000, max: 4294967294 },
    4294967295,
] as const satisfies AsNumbers;

const bad_tcp_flags: readonly FilterRule<never, never, never>[] = [
    { description: "Bad flags FIN+SYN", if: { protocol: "tcp", tcp_flags: { set: ["fin", "syn"], unset: [] } }, then: "drop" },
    { description: "Bad flags SYN+RST", if: { protocol: "tcp", tcp_flags: { set: ["syn", "rst"], unset: [] } }, then: "drop" },
    { description: "Bad flags FIN+RST", if: { protocol: "tcp", tcp_flags: { set: ["fin", "rst"], unset: [] } }, then: "drop" },
    { description: "Bad flags FIN without ACK", if: { protocol: "tcp", tcp_flags: { set: ["fin"], unset: ["ack"] } }, then: "drop" },
    { description: "Bad flags FIN+URG", if: { protocol: "tcp", tcp_flags: { set: ["fin", "urg"], unset: [] } }, then: "drop" },
    {
        description: "Bad flags Xmas scan",
        if: { protocol: "tcp", tcp_flags: { set: ["fin", "syn", "psh", "urg"], unset: [] } },
        then: "drop",
    },
];

/** Values that are the same in all networks. Each value comes from a public standard. `presets` is a global name, thus you can write `presets.bogons` without an import. */
export const presets = {
    /** Address blocks that are not a correct source or destination on the internet. They come from the IANA IPv4 and IPv6 Special-Purpose Address Registries (RFC 6890). Each block shows the RFC that reserves it. Use the blocks that your filters need, for example `presets.bogons.ipv4.loopback`. */
    bogons,

    /** The private IPv4 ranges of RFC 1918, in the sequence of their addresses. */
    rfc1918: [bogons.ipv4.private10, bogons.ipv4.private172, bogons.ipv4.private192] as const,

    /** The default route of each family, which matches all destinations: `0.0.0.0/0` (RFC 4632) and `::/0` (RFC 4291). */
    default_routes: { ipv4: "0.0.0.0/0", ipv6: "::/0" } as const satisfies Record<"ipv4" | "ipv6", Prefix>,

    /** Well-known ports. Their names are the service names in the IANA Service Name and Transport Protocol Port Number Registry (RFC 6335). */
    ports: {
        /** DNS, RFC 1035. */
        dns: 53,
        /** The DHCP and BOOTP server, RFC 2131. */
        dhcp_server: 67,
        /** The DHCP and BOOTP client, RFC 2131. */
        dhcp_client: 68,
        /** NTP, RFC 5905. */
        ntp: 123,
        /** SNMP, RFC 3411. */
        snmp: 161,
        /** BGP, RFC 4271. */
        bgp: 179,
        /** The ports of Windows networks, from the IANA list: the MS-RPC endpoint mapper (135), NetBIOS (137 to 139, RFC 1001 and RFC 1002), and SMB (445). */
        windows_networking: [135, { min: 137, max: 139 }, 445],
    } as const satisfies Record<string, Ports>,

    /**
     * Route policy rules that reject the routes that a neighbor must not send (MANRS action 1, filtering). Use them in an import, or in a policy that all imports call. In sequence, they reject:
     *
     * - IPv4 prefixes shorter than /8 or longer than /24.
     * - IPv6 prefixes shorter than /16 or longer than /48.
     * - Routes with the RPKI state `invalid` (RFC 6811).
     *
     * A longer prefix is too small for the global table (RFC 7454, section 6.1.3). A shorter prefix is larger than all blocks that one network has.
     *
     * Make a policy from them, `"common-sanity": presets.bgp_sanity`, or put them in a list: `merge([presets.bgp_sanity, own_rule])`.
     */
    bgp_sanity,

    /**
     * AS numbers that a route on the internet must not have, as the NLNOG BGP Filter Guide lists them:
     *
     * - 0 (RFC 7607).
     * - 23456, which is AS_TRANS (RFC 6793).
     * - 64496 to 64511 and 65536 to 65551, for documentation (RFC 5398).
     * - 64512 to 65534 and 4200000000 to 4294967294, for private use (RFC 6996).
     * - 65535 and 4294967295 (RFC 7300).
     * - 65552 to 131071, which IANA keeps reserved.
     *
     * These are the IANA special-purpose AS numbers (RFC 7249) and the reserved AS numbers. The list does not include the AS number of RFC 7534. If one of these numbers is in the path of a route, the route comes from a private network or is an error. To reject these routes, write `{ if: { as_path_contains: presets.bogon_asns }, then: "reject" }`.
     */
    bogon_asns,

    /** The IKE algorithms that all devices with IKEv2 must have (RFC 8247): AES-CBC with a 256-bit key, HMAC-SHA-256, and Diffie-Hellman group 14. Add the lifetime: `ike: { ...presets.ipsec_rfc8247, lifetime: 86400 }`. */
    ipsec_rfc8247: {
        encryption: "aes-256-cbc",
        integrity: "hmac-sha2-256-128",
        prf: "hmac-sha2-256",
        dh_group: 14,
    } as const satisfies Omit<IpsecIke, "lifetime">,

    /** Firewall rules for a forward chain. They discard packets with TCP flags that no correct TCP packet has (RFC 9293). To put them in your list, use `merge`. */
    bad_tcp_flags,

    /**
     * UDP services that send a large reply to a small request. Attackers use them to send a flood to a target. Thus the flood comes from these ports.
     *
     * The list has most ports of the CISA alert TA14-017A, "UDP-Based Amplification Attacks". It does not have the ports of TFTP, BitTorrent, Kad, Quake, and Steam. It also has six more services that attackers frequently use for the same attack: SLP, MS-SQL, ARD, CoAP, Ubiquiti, and DVR.
     *
     * In a rule, write the ports by name: `src_port: [presets.udp_amplifiers.qotd, presets.udp_amplifiers.chargen]`.
     */
    udp_amplifiers: {
        qotd: 17,
        chargen: 19,
        dns: 53,
        portmap: 111,
        ntp: 123,
        netbios: 137,
        snmp: 161,
        cldap: 389,
        slp: 427,
        rip: 520,
        ms_sql: 1434,
        ssdp: 1900,
        ard: 3283,
        ws_discovery: 3702,
        mdns: 5353,
        coap: 5683,
        ubiquiti: 10001,
        memcached: 11211,
        dvr: 37810,
    } as const,
};
