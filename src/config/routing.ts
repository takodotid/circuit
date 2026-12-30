import type { Family, HostAddress, IP, IPv4, IPv6, Named, OneOrMore, Ordered, Prefix, Rate, Secret } from "./common";
import type { CommunitiesRule, NeighborCommunities } from "./communities";
import { ACTIONS, CALL_RULE, closest, COMMUNITIES_EXPORT, COMMUNITIES_IMPORT, ROUTE_MATCH, ROUTE_RULE, ROUTE_SET } from "./keys";
import type { AnyFacts, NetworkFacts } from "./network";

/** A route that you write manually, and not a route that the device learns. `I` is the ports and interfaces of the device, `F` its VRFs, and `T` its tables. */
export type StaticRoute<I extends string, F extends string, T extends string> = {
    /** The destination prefix. */
    prefix: Prefix;
    /** The next-hop address, with or without its length. A link-local next hop, in `fe80::/10`, also needs `interface`. */
    next_hop?: HostAddress;
    /** The port or interface that the traffic goes out through. For a link without a next-hop address, write only this field. With `next_hop`, it is the interface that connects to the next hop, such as `{ next_hop: "fe80::1", interface: "10g-1" }`. Some platforms reject a route with the two fields. The feature matrix in the platforms reference shows these platforms. */
    interface?: I;
    /** Discard the traffic. This is the usual method to originate an aggregate in BGP. Do not write it together with `next_hop` or `interface`. */
    blackhole?: true;
    /** Remove the route while BFD shows that `next_hop` is down. When `next_hop` answers again, the device installs the route again. This field needs `next_hop`. */
    bfd?: true;
    /** The preference between routes to the same prefix, from 1 to 255. The device uses the route with the lowest distance. The default is 1. */
    distance?: number;
    /** The VRF of the route, from `routing.vrfs`. Do not write `vrf` and `routing_table` together. */
    vrf?: F;
    /** The table of the route, from `routing.tables`, or `main`. The default is the main routing table. Do not write `vrf` and `routing_table` together. */
    routing_table?: T | "main";
    /** The function of the route. */
    description?: string;
};

/**
 * The relation of a BGP neighbor to your network, with the roles of RFC 9234:
 *
 * - `provider`: a network that gives transit to you.
 * - `customer`: a network that you give transit to.
 * - `peer`: a network that you exchange routes with. Each network sends only its routes.
 * - `rs`: the route server of an exchange.
 * - `rs-client`: a network that uses your route server.
 */
export type BgpRole = "provider" | "customer" | "peer" | "rs" | "rs-client";

/** A prefix limit that does not keep the session closed. The session opens again after a time, or it does not close. */
export type PrefixLimit =
    | {
          /** The maximum number of prefixes that the neighbor can announce. */
          limit: number;
          /** Close the session, and open it again after this number of seconds. */
          restart_after: number;
          warn_only?: never;
      }
    | {
          /** The maximum number of prefixes that the neighbor can announce. */
          limit: number;
          /** Keep the session up, and only log a message. */
          warn_only: true;
          restart_after?: never;
      };

/**
 * The type of routes that a BGP session transmits:
 *
 * - `ipv4` and `ipv6`: the usual routes.
 * - `vpnv4` (RFC 4364) and `vpnv6` (RFC 4659): the routes of VRFs with route targets.
 * - `l2vpn-vpls`: the routes of VLANs with `vpls` (RFC 4761, OpenConfig `L2VPN_VPLS`).
 * - `l2vpn-evpn`: the EVPN routes of VXLAN segments (RFC 7432, RFC 8365).
 */
export type BgpFamily = Family | "vpnv4" | "vpnv6" | "l2vpn-vpls" | "l2vpn-evpn";

/** The settings that a BGP neighbor has, or gets from its group. `P` is the policies of the device, `T` its tables, and `F` its VRFs. `Net` is the settings of the network. */
export type NeighborSettings<P extends string, T extends string, F extends string = string, Net extends NetworkFacts = AnyFacts> = {
    /** The neighbor's AS. If it is the same as your AS, the session is internal (iBGP). */
    remote_as?: number;
    /** The name or the function of the neighbor. */
    description?: string;
    /** The source address of the session, with or without its length. The default is the address of the egress interface. */
    local_address?: HostAddress;
    /** The policy for the routes that the device learns from this neighbor, from `routing.policies`. Without this field, the device does not accept routes. */
    import_policy?: P;
    /** The policy for the routes that the device announces to this neighbor, from `routing.policies`. Without this field, the device does not announce routes. */
    export_policy?: P;
    /** The relation of the neighbor to your network, such as `provider` for a transit. With this field, the two sides reject a route leak (RFC 9234). This field is only for eBGP neighbors that are not in the same confederation. */
    role?: BgpRole;
    /** There is more than one hop between this device and the neighbor. If an eBGP neighbor is not on a network of the device, its session needs this field. Without the field, that session stays down. */
    multihop?: boolean;
    /** Send packets with TTL 255, and accept only BGP packets that come with TTL 255. Thus the device accepts packets only from a directly connected neighbor (GTSM, RFC 5082). Do not write it together with `multihop`. */
    ttl_security?: boolean;
    /** This router is a route reflector, and the neighbor is its client. The router sends the client the routes that it learns from its other iBGP neighbors (RFC 4456). This field is only for iBGP neighbors. On Junos, this field needs `routing.bgp.cluster_id`. */
    route_reflector_client?: boolean;
    /** Announce a default route to the neighbor, in each `ipv4` and `ipv6` family of the session. The device announces it also when it has no default route. The export policy does not apply to it. */
    send_default_route?: boolean;
    /** The TCP MD5 password. The neighbor must have the same password. */
    password?: Secret;
    /** If the neighbor announces more prefixes than this number, the device closes the session. The session stays closed until you clear it manually. On RouterOS, the command is `/routing bgp session clear <session> flag=limit-exceeded`. Write `{ limit, restart_after }` to open the session again after that number of seconds. Write `{ limit, warn_only: true }` to only log a message. */
    max_prefixes?: number | PrefixLimit;
    /** The number of seconds without a message before the session goes down. The minimum is 3. On VRP and Raisecom ROS, this field needs `keepalive`. */
    hold_time?: number;
    /** The number of seconds between keepalive messages. On VRP and Raisecom ROS, this field needs `hold_time`. */
    keepalive?: number;
    /**
     * The address families of the session. The default is the family of the neighbor address.
     *
     * `vpnv4` and `vpnv6` send the routes of each VRF with `route_targets` to a different PE, and receive the routes of the far VRFs. `l2vpn-vpls` does the same for each VLAN with `vpls`. Thus the PEs find each other and make the pseudowires. Write these families on an iBGP session in the main routing table. The session goes from the LSR ID of this router, which is its `local_address`, to the LSR ID of the far PE. An IPv6 session goes from `ipv6_transport_address`.
     *
     * These families need `routing.mpls`, because the traffic goes across the core with labels.
     *
     * `l2vpn-evpn` sends the EVPN routes of each VXLAN with `evpn` to a different VTEP, and receives the routes of the far VTEPs. Write it on an iBGP session from the `local_address` of the VXLANs to the address of the far VTEP.
     *
     * Route targets select the routes that a VRF, a VPLS, or an EVPN segment accepts. Thus `import_policy` and `export_policy` apply only to `ipv4` and `ipv6` routes.
     */
    address_families?: readonly BgpFamily[];
    /** The device waits for the connection from the neighbor, and it does not connect to the neighbor. */
    passive?: boolean;
    /** Use BFD to find a dead link in less than one second. */
    bfd?: boolean;
    /** Graceful restart (RFC 4724). While BGP starts again on one side, the other side keeps its routes, and the traffic continues. */
    graceful_restart?: boolean;
    /** The table for the routes from this neighbor, from `routing.tables`, or `main`. The default is the main routing table. On RouterOS, the session also announces routes from that table. Thus, for each prefix of `originated_prefixes` that the session announces, that table must also have a route. A session that is up uses a new table only after it starts again. */
    routing_table?: T | "main";
    /** The VRF of the session, from `routing.vrfs`. The device connects to the neighbor through the interfaces of the VRF, and it puts the routes from the neighbor in the VRF. The session announces only routes of the VRF. Thus, for each prefix of `originated_prefixes` that the session announces, the VRF must have a route. Do not write `vrf` and `routing_table` together. */
    vrf?: F;
    /** The groups of the neighbor in the `communities` of the network, and the blackhole community of the neighbor. An example is `{ groups: ["transit"], blackhole: "64501:666" }`. Circuit uses them to write the `{ communities }` rules of the policies of this neighbor. You can write this field only if the network has `communities`. */
    communities?: Net["communities"] extends true ? NeighborCommunities<Net["groups"]> : "permitted only if circuit.ts has communities";
};

/** One BGP session. It gets each setting that it does not have from its neighbor group. */
export type Neighbor<
    P extends string,
    G extends string,
    T extends string,
    F extends string = string,
    Net extends NetworkFacts = AnyFacts,
> = NeighborSettings<P, T, F, Net> & {
    /** The address of the neighbor. */
    address: IP;
    /** The neighbor group, from `routing.bgp.neighbor_groups`. The neighbor gets each setting that it does not have from this group. */
    neighbor_group?: G;
};

/** A prefix that BGP announces for all the longer prefixes in it (RFC 4271). */
export type BgpAggregate = {
    /** The aggregate. BGP announces it while BGP has a route to a longer prefix in it, from a neighbor or from `originated_prefixes`. The aggregate goes only to the neighbors with an export policy that accepts it. The device discards the traffic to an address in the aggregate if no route to a longer prefix contains that address. */
    prefix: Prefix;
    /** Announce only the aggregate, and not the routes to the longer prefixes in it. */
    summary_only?: true;
};

/** A BGP confederation (RFC 5065). Other networks receive routes from one AS, but that AS contains member ASes, and each member AS has a different iBGP. */
export type BgpConfederation = {
    /** The AS number that the confederation shows to all neighbors that are not in it. This is usually the `asn` of the network. */
    identifier: number;
    /** The other member ASes, without the member AS of this router. If the `remote_as` of a neighbor is in this list, the neighbor is in the confederation. The router shows that neighbor `routing.bgp.asn`. If the router has no neighbor in a different member AS, write an empty list. */
    member_as: readonly number[];
};

/** The BGP settings of this device. `G` is the neighbor groups of the device. */
export type Bgp<P extends string, G extends string, T extends string, F extends string = string, Net extends NetworkFacts = AnyFacts> = {
    /** The AS number of this device. The default is the `asn` of the network. In a confederation, it is the member AS of this router. */
    asn?: number;
    /** The AS of this router is a member AS of a confederation, such as `{ identifier: 64500, member_as: [65002, 65003] }`. */
    confederation?: BgpConfederation;
    /** The cluster ID of this route reflector (RFC 4456). Reflectors with the same clients use the same ID. The default is the router ID. On Junos, `route_reflector_client` needs this field. */
    cluster_id?: IPv4;
    /** The prefixes that this device originates. The device must have a route for each prefix, such as a static blackhole route. The export policies continue to select the neighbors that get them. */
    originated_prefixes?: readonly Prefix[];
    /** The aggregates that BGP announces, such as `{ prefix: "198.51.100.0/24", summary_only: true }`. */
    aggregates?: readonly BgpAggregate[];
    /** The settings that two or more neighbors use, by group name. */
    neighbor_groups?: Named<G, NeighborSettings<P, T, F, Net>>;
    /** The BGP sessions, by name. */
    neighbors?: Record<string, Neighbor<P, NoInfer<G>, T, F, Net>>;
};

/** The time that BFD uses to find a dead neighbor. If the device does not receive `multiplier` packets in sequence, the neighbor is down. The time in milliseconds is `interval` multiplied by `multiplier`. */
export type Bfd = {
    /** The number of milliseconds between the packets that this device sends. The device also tells the neighbor that this is the minimum time between its packets. */
    interval: number;
    /** The number of missing packets in sequence before the neighbor is down. */
    multiplier: number;
};

/** A route origin validation server (RFC 8210). */
export type RpkiServer = {
    /** The address on which the validator listens. */
    address: IP;
    /** The RTR port of the validator, such as 323 or 8282. */
    port: number;
    /** The operator or the function of the validator. */
    description?: string;
};

/** How OSPFv2 routers sign the packets on a link. All routers on the link use the same algorithm, key ID, and key. */
export type OspfAuthentication = {
    /** The algorithm: `md5` (RFC 2328), or HMAC-SHA (RFC 5709). */
    algorithm: "md5" | "hmac-sha-1" | "hmac-sha-256" | "hmac-sha-384" | "hmac-sha-512";
    /** The ID of the key, from 0 to 255. */
    key_id: number;
    /** The key. With `md5`, the maximum is 16 characters (RFC 2328). */
    key: Secret;
};

/** The OSPF settings of one interface. */
export type OspfInterface = {
    /** The cost of the traffic out through this interface, from 1 to 65535. A lower cost is better. Without this field, the device calculates the cost from the interface speed. */
    cost?: number;
    /** Advertise the network of the interface, but do not make an adjacency on it. */
    passive?: boolean;
    /**
     * The OSPF network type of the link (RFC 2328). The default is `broadcast`. On `broadcast` and `non-broadcast`, the routers elect a designated router (DR).
     *
     * `point-to-multipoint` uses the link as a point-to-point link to each neighbor, without a DR. An example is a radio link on which some routers do not hear the other routers. `non-broadcast` (NBMA) is for a link without multicast. Thus that type needs `neighbors`. These two types are for OSPFv2 only.
     */
    network?: "broadcast" | "point-to-point" | "point-to-multipoint" | "non-broadcast";
    /** The address on this link of each OSPF neighbor, for a link without multicast. The device sends its hello packets to each address. This field needs the `network` type `non-broadcast` or `point-to-multipoint`. Without this field, `point-to-multipoint` uses multicast to find its neighbors. VRP accepts this field only with `non-broadcast`. */
    neighbors?: readonly IPv4[];
    /** The priority of this device, from 0 to 255, in the election of the designated router (DR) and the backup (RFC 2328, section 9.4). The router with the highest priority becomes the DR. A router with 0 cannot become the DR or the backup. This field is for `broadcast` and `non-broadcast` links. The default is the default of the platform: 128 on RouterOS, and 1 on VRP, Raisecom ROS, and FortiOS. */
    priority?: number;
    /** The number of seconds between hello packets, from 1 to 65535. All routers on the link use the same value. The default is 10. On VRP and FortiOS, the default is 30 for a `non-broadcast` or `point-to-multipoint` link. */
    hello_interval?: number;
    /** The number of seconds without a hello packet before a neighbor is down. It is more than `hello_interval`, and the maximum is 65535. All routers on the link use the same value. Write this field together with `hello_interval`, because platforms calculate different values without it. If you write no timer, the default is 40. On VRP and FortiOS, that default is 120 for a `non-broadcast` or `point-to-multipoint` link. */
    dead_interval?: number;
    /** Sign all packets. Then the device ignores a router without the key. This field is for OSPFv2 only. */
    authentication?: OspfAuthentication;
    /** Use BFD to find a dead neighbor in less than one second. */
    bfd?: boolean;
};

/** An OSPF area ID. It is four numbers with dots between them, for example `0.0.0.0` for the backbone. */
export type OspfAreaId = `${number}.${number}.${number}.${number}`;

/** A range of addresses of an area. The border router (ABR) announces the range to the other areas as one route (RFC 2328, section 3.5). */
export type OspfRange = {
    /** The range, such as `10.1.0.0/16`. The router does not announce each network of the area in this range. */
    prefix: Prefix;
    /** With `true`, the router announces the range as one route, while the area has a network in it. With `false`, the router does not announce the range. Then the other areas have no route to those networks. */
    advertise: boolean;
    /** The cost of the range, from 0 to 16777214. The default is the largest cost of the networks of the area in the range (RFC 2328, section 12.4.3). This field needs `advertise: true`. */
    cost?: number;
};

/** A virtual link to a different border router (ABR), across an area that contains the two routers. It connects this device to the backbone (RFC 2328, section 15). Write a virtual link at each end, with the router ID of the other end. */
export type OspfVirtualLink = {
    /** The area that the link goes across. This device must have interfaces in it. It cannot be the backbone, a stub area, or an NSSA. */
    transit_area_id: OspfAreaId;
    /** The router ID of the border router at the far end. */
    router_id: IPv4;
};

/** One OSPF area of the device. */
export type OspfArea<I extends string> = {
    /** The type of the area. `stub` accepts no external routes, which are the routes that a router redistributes into OSPF (RFC 2328). `nssa` accepts no external routes from other areas, but it can redistribute the external routes of its routers (RFC 3101). The default is a usual area. Do not write this field on the backbone, `0.0.0.0`. */
    type?: "stub" | "nssa";
    /** Do not announce routes from other areas into the area, but only a default route. The area is then a Totally Stubby Area, or a Totally NSSA. This field needs `type`. */
    no_summaries?: boolean;
    /** The cost of the default route that this device announces into the area as its border router (ABR), from 1 to 16777214. This field needs `type`. Without this field, RouterOS and Junos announce no default route. */
    stub_default_cost?: number;
    /** The ranges that this device announces to the other areas as a replacement for the networks of this area. Write each range only one time. The device must be a border router (ABR), with two or more areas. */
    ranges?: readonly OspfRange[];
    /** Links across a different area to border routers in the backbone, for each OSPF version on the device. Write them only in the backbone, `0.0.0.0`, on a device with two or more areas. They are for a border router without a link into the backbone, or for a backbone in two parts. A virtual link needs `routing.router_id`. */
    virtual_links?: readonly OspfVirtualLink[];
    /** Tell the routers of the area how much bandwidth is available on each link that runs RSVP-TE (RFC 3630). A tunnel with `cspf` uses this information to find its path. This field is for OSPFv2 only, in the main routing table. */
    traffic_engineering?: true;
    /** The ports and interfaces of the device in this area, each with its OSPF settings. */
    interfaces: Named<I, OspfInterface>;
};

/** OSPF, version 2 for IPv4 and version 3 for IPv6. `F` is the VRFs of the device. */
export type Ospf<I extends string, F extends string = string> = {
    /** The versions that run: `ipv4` for OSPFv2, and `ipv6` for OSPFv3. The default is `ipv4`. */
    address_families?: readonly Family[];
    /** The VRF of OSPF, from `routing.vrfs`. All interfaces of this OSPF must route in that VRF. The routes that OSPF learns go into it. The default is the main routing table. */
    vrf?: F;
    /** The areas, by area ID, for example `0.0.0.0`. Each area contains its interfaces. */
    areas: Record<OspfAreaId, OspfArea<I>>;
    /** The routes from other sources that OSPF announces. */
    redistribute?: readonly ("connected" | "static")[];
};

/** An IS-IS network entity title: the area, the system ID in three groups, and `00`. */
export type IsisNet = `${string}.${string}.${string}.${string}.00`;

/** The IS-IS settings of one interface. */
export type IsisInterface = {
    /** The cost of the traffic out through this interface, from 1 to 16777214. It applies to IPv4 and IPv6, at each level on the device. A lower cost is better. The default is the default of the platform, which is usually 10. */
    metric?: number;
    /** Advertise the networks of the interface, but do not make an adjacency on it. */
    passive?: boolean;
    /** The link type. The default is `broadcast`. On `point-to-point`, the routers do not elect a designated router. */
    network?: "broadcast" | "point-to-point";
    /** Use BFD to find a dead neighbor in less than one second. */
    bfd?: boolean;
};

/** How IS-IS routers sign packets, with the names of the OpenConfig key chain. The device ignores a router without the key. All routers at the level use the same algorithm, key ID, and key. For level 1, these are the routers of the area. For level 2, these are the routers of all areas. */
export type IsisAuthentication =
    | {
          /** HMAC-MD5 (RFC 5304). */
          algorithm: "hmac-md5";
          /** The key. On FortiOS, the maximum is 35 characters. */
          key: Secret;
          key_id?: never;
      }
    | {
          /** HMAC-SHA (RFC 5310). */
          algorithm: "hmac-sha-1" | "hmac-sha-256" | "hmac-sha-384" | "hmac-sha-512";
          /** The ID of the key, from 0 to 65535. On Junos, the maximum is 63. Each packet contains this ID, and thus the receiver can find the key (RFC 5310). */
          key_id: number;
          /** The key. */
          key: Secret;
      };

/** The IS-IS settings of one level. */
export type IsisLevel = {
    /** Sign the hello packets, the LSPs, and the sequence number packets of the level. */
    authentication?: IsisAuthentication;
};

/** The level 2 routes that a router on the two levels leaks into level 1 (RFC 5302). `P` is the policies of the device. */
export type IsisLevel2ToLevel1<P extends string> = {
    /** The policy that selects the routes, from `routing.policies`. The policy checks the prefix of each route. The routes that the policy accepts go into level 1 with the up/down bit, and thus they cannot go back to level 2. Its rules can match only `family`, `prefix`, `prefix_set`, and `prefix_length`, and they cannot have `set`. The policies that it calls have the same limits. */
    import_policy: P;
};

/** IS-IS (ISO/IEC 10589, RFC 1195) with wide metrics (RFC 5305). `P` is the policies of the device. */
export type Isis<I extends string, P extends string = string> = {
    /** The network entity title (NET) of the device: its area, its system ID, and `00`, such as `49.0001.0102.5500.1001.00`. Two devices cannot have the same system ID. */
    net: IsisNet;
    /** The levels on the device. `level-1` is for the area of the device, `level-2` is between areas, and `level-1-2` runs the two levels. */
    level_capability: "level-1" | "level-2" | "level-1-2";
    /** The families that IS-IS routes: `ipv4`, `ipv6`, or the two families. IPv4 and IPv6 use one topology (RFC 5308). Thus each link between IS-IS routers must have the two families, unless `multi_topology` is on. */
    address_families: readonly Family[];
    /** Route IPv6 in a different topology (RFC 5120, MT ID 2). Then IPv6 uses only the links that run it. A router that routes only IPv4 continues to make adjacencies. Write this field on all routers that route IPv6 in IS-IS. This field needs `ipv6` in `address_families`. */
    multi_topology?: boolean;
    /** Sign all IS-IS packets with one key, at each level on the device. For a different key for each level, use `levels`. Do not write the two fields together. */
    authentication?: IsisAuthentication;
    /** The settings of level 1 or level 2, such as `{ 2: { authentication: { algorithm: "hmac-md5", key: secret("ISIS_L2_KEY") } } }`. Write only the levels that the device runs. VRP accepts a key for each level on broadcast links only, because a point-to-point link sends one hello packet for the two levels. */
    levels?: { 1?: IsisLevel; 2?: IsisLevel };
    /** The ports and interfaces of the device that run IS-IS, each with its settings. */
    interfaces: Named<I, IsisInterface>;
    /** Set the overload bit in the LSPs of the device (ISO/IEC 10589). Then other routers do not route traffic through the device, but they keep the routes to its networks. Use it before maintenance, or for a route reflector that is not in the path of the traffic. */
    overload_bit?: boolean;
    /** Leak level 2 routes into level 1 (RFC 5302), such as `{ import_policy: "loopbacks" }`. Then the routers of the area use the shortest path to these routes. Without a leak, they use the default route to the nearest router on the two levels. This field needs `level_capability: "level-1-2"`. Without this field, no level 2 route goes into level 1. */
    level2_to_level1?: IsisLevel2ToLevel1<P>;
};

/** The LDP label policies for one neighbor. `P` is the policies of the device. */
export type LdpNeighbor<P extends string = string> = {
    /** The policy for the labels that the device accepts from this neighbor, from `routing.policies`. It replaces `routing.mpls.ldp.import_policy`. Its rules can match the same fields as that policy. */
    import_policy?: P;
    /** The policy for the labels that the device gives to this neighbor, from `routing.policies`. It replaces `routing.mpls.ldp.export_policy`. Its rules can match the same fields as that policy. */
    export_policy?: P;
};

/** LDP (RFC 5036). The device gives a label to each route of its IGP, and it tells its LDP neighbors these labels. `P` is the policies of the device. */
export type Ldp<I extends string, P extends string = string> = {
    /** The LSR ID of the device, which identifies it to other LDP routers. LDP sessions go between LSR IDs. Thus it is the address of a loopback that OSPF or IS-IS announces. */
    lsr_id: IPv4;
    /** The routes that LDP gives labels to, such as `["ipv4", "ipv6"]`. `ipv4` is for routes to IPv4 prefixes, and `ipv6` is for routes to IPv6 prefixes (RFC 7552). The default is `ipv4`. If the device and an LDP neighbor run the two families, they have one IPv6 session. That session has the labels of the two families. With `ipv6`, this field needs `ipv6_transport_address`. */
    address_families?: readonly Family[];
    /** The IPv6 address from which LDP runs its IPv6 sessions, such as `2001:db8:ffff::1`. It is an IPv6 address of a loopback that OSPFv3 or IS-IS announces. LDP needs this address because it has no IPv6 LSR ID. The IPv4 sessions go from `lsr_id`. This field needs `ipv6` in `address_families`. */
    ipv6_transport_address?: IPv6;
    /** Use an IPv4 session, between LSR IDs, with a neighbor that runs the two families of LDP (RFC 7552, section 6.1.1). Targeted sessions and pseudowires to an LSR ID need this field. Write it on all LDP routers that the device has a session with. RFC 7552 keeps a session down when the two ends prefer different families. The default is IPv6. This field needs `ipv6` in `address_families`. */
    prefer_ipv4_transport?: true;
    /** The ports and interfaces that forward MPLS and run LDP, each to a different LDP router. Each one must have an IPv4 address, and it must route in the main routing table. */
    interfaces: readonly I[];
    /** Targeted LDP (RFC 5036, section 2.4.2). These are the LSR IDs of the LDP routers across the core that the device must have a session with. An example is a PE at a different site. Also write this device as a target on the far router. Without that target, the far router can ignore this device. A pseudowire makes a session to its peer, and thus it does not use a target. */
    targets?: readonly IPv4[];
    /** The policy for the labels that the device accepts from its LDP neighbors, from `routing.policies`. The policy checks the prefix of each label, and the device keeps the labels that the policy accepts. Its rules can match only `family`, `prefix`, `prefix_set`, and `prefix_length`, and they cannot have `set`. The default is all labels. */
    import_policy?: P;
    /** The policy for the labels that the device gives to its LDP neighbors, from `routing.policies`. For example, the policy can accept only the loopbacks of the device. The policy checks the prefix of each route to which LDP gives a label. The device tells its neighbors the labels that the policy accepts. Its rules can match the same fields as `import_policy`. The default is all labels. */
    export_policy?: P;
    /** The label policies for some LDP neighbors, by LSR ID, such as `{ "192.0.2.3": { import_policy: "its-loopback" } }`. The policy of a neighbor replaces `import_policy` or `export_policy` only for the labels of that neighbor. */
    neighbors?: Readonly<Record<IPv4, LdpNeighbor<P>>>;
};

/** The RSVP-TE settings of one port or interface. `A` is the admin groups of the device. */
export type RsvpTeInterface<A extends string = string> = {
    /** The bandwidth that all tunnels across the link together can reserve on it, such as `"40G"`. This is the Maximum Reservable Bandwidth of RFC 3630. With `traffic_engineering` in OSPF, the other routers learn it, and CSPF uses it. */
    bandwidth: Rate;
    /** The admin groups of the link, from `routing.mpls.rsvp_te.admin_groups`, such as `["red"]`. This is the Administrative Group of RFC 3630. With `traffic_engineering` in OSPF, the other routers learn the groups. The `admin_groups` of a path then select the links of some groups, or do not use them. */
    admin_groups?: readonly A[];
};

/** One hop of an `explicit_path` (RFC 3209, section 4.3.3), with the names of OpenConfig. */
export type ExplicitHop = {
    /** An address of the router at the end of the hop. For a `strict` hop, it is the address on the link from the previous router. */
    address: IPv4;
    /** The type of the hop. With `strict`, the router is the next one, across a link from the previous router. With `loose`, the tunnel can go across other routers to get there, as the IGP routes it. */
    hop_type: "strict" | "loose";
};

/** The links that a path can use, by admin group (RFC 3209, section 4.7.4), with the names of OpenConfig. Each field is a list of groups from `routing.mpls.rsvp_te.admin_groups`. */
export type AdminGroupConstraints<A extends string = string> = {
    /** The path does not use a link that is in one or more of these groups. */
    exclude_group?: readonly A[];
    /** The path uses only links that are in all of these groups. */
    include_all_group?: readonly A[];
    /** The path uses only links that are in one or more of these groups. */
    include_any_group?: readonly A[];
};

/** The path of a tunnel: the hops that you write, or a path that CSPF calculates. */
export type TunnelPath<A extends string = string> =
    | {
          /** The routers that the tunnel goes across, in sequence. The last one is the router at the end of the tunnel. An example is `[{ address: "10.0.12.2", hop_type: "strict" }, { address: "10.0.23.2", hop_type: "strict" }]`. */
          explicit_path: readonly ExplicitHop[];
          cspf?: never;
          admin_groups?: never;
      }
    | {
          /** The router uses CSPF to calculate the shortest path on which all links have the `bandwidth` available. CSPF needs `traffic_engineering` on an OSPF area, which tells the routers the bandwidth of each link. */
          cspf: true;
          explicit_path?: never;
          /** The links that CSPF can use for the path, by admin group, such as `{ exclude_group: ["red"] }`. The default is all links. */
          admin_groups?: AdminGroupConstraints<A>;
      };

/** A path that a tunnel moves to while its primary path is down. */
export type SecondaryPath<A extends string = string> = TunnelPath<A> & {
    /** Make the path before the tunnel needs it. Then, when the primary path goes down, the tunnel moves to this path immediately. Without this field, the router makes the path only after the primary path goes down. */
    standby?: true;
};

/** A priority of RSVP-TE (RFC 3209, section 4.7.1). The highest priority is 0, and the lowest is 7. */
export type TePriority = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

/** A tunnel that starts at this router (RFC 3209). It is a path of labels to a different router, and it reserves bandwidth on each link of the path. The `explicit_path` or the `cspf` of the tunnel is its primary path. `A` is the admin groups of the device. */
export type RsvpTeTunnel<A extends string = string> = TunnelPath<A> & {
    /** The function of the tunnel. */
    description?: string;
    /** The LSR ID of the router at the end of the tunnel, such as `10.255.0.3`. The tunnel starts at the `routing.mpls.ldp.lsr_id` of this router. */
    destination: IPv4;
    /** The bandwidth that the tunnel reserves on each link of its path, such as `"1G"`. The path does not use a link with less bandwidth available. If there is no path with this bandwidth, the tunnel stays down. The default is no reservation. */
    bandwidth?: Rate;
    /**
     * The paths that the tunnel moves to while its primary path is down, by name. The tunnel tries them in the sequence that you write, such as `{ "pe-03-around": { cspf: true, admin_groups: { exclude_group: ["red"] } } }`. When the primary path is up again, the tunnel moves back.
     *
     * Each name is a path on the device, and the primary path has the name of its tunnel. Thus all tunnels and paths of the device must have different names.
     */
    secondary_paths?: Readonly<Record<string, SecondaryPath<A>>>;
    /** The rank of the tunnel when it gets bandwidth that other tunnels reserved (RFC 3209, section 4.7). If a link does not have enough bandwidth available, the tunnel gets the bandwidth of tunnels with a lower `hold_priority`. Those tunnels go down. Write `hold_priority` together with this field. */
    setup_priority?: TePriority;
    /** The rank of the tunnel when it keeps its bandwidth. Only a tunnel with a higher `setup_priority` can get that bandwidth. The rank must be the same as `setup_priority`, or higher (RFC 3209, section 4.7.3). Write `setup_priority` together with this field. */
    hold_priority?: TePriority;
    /** Each router on the path records its address and label in the messages of the tunnel. Thus this router learns the path of the tunnel (RFC 3209, section 4.4). */
    record_route?: true;
};

/** RSVP-TE (RFC 3209): tunnels across the core on paths that you select, each with reserved bandwidth. `A` is the admin groups of the device. */
export type RsvpTe<I extends string, A extends string = string> = {
    /** The admin groups, by name, such as `{ red: 0, blue: 1 }`. Each value is a bit, from 0 to 31, of the Administrative Group of RFC 3630. A link is in some of the groups. The path of a tunnel uses only the links of some groups, or does not use them. Write the same bit for a name on all routers. */
    admin_groups?: Named<A, number>;
    /** The ports and interfaces that run RSVP-TE, each to a different RSVP-TE router. Each one has the bandwidth that tunnels can reserve on it, such as `{ "100g-1": { bandwidth: "40G" } }`. Each one must have an IPv4 address, and it must route in the main routing table. Write the links of a tunnel on all routers of its path, and also on the last router. */
    interfaces: Named<I, RsvpTeInterface<NoInfer<A>>>;
    /** The tunnels that start at this router, by name, such as `{ "pe-03": { destination: "10.255.0.3", bandwidth: "1G", cspf: true } }`. Each pseudowire to the `destination` of a tunnel goes across the core in that tunnel. */
    tunnels?: Readonly<Record<string, RsvpTeTunnel<NoInfer<A>>>>;
};

/** MPLS (RFC 3031): packets go across the network by their labels. `A` is the admin groups of the device. */
export type Mpls<I extends string, P extends string = string, A extends string = string> = {
    /** LDP, which gives the labels. */
    ldp: Ldp<I, P>;
    /** The RSVP-TE tunnels, which you can use together with LDP. For example, a tunnel can reserve bandwidth for a pseudowire on a path that you select. */
    rsvp_te?: RsvpTe<I, A>;
};

/** A routing table that the device has together with the main routing table. It has no interfaces. It gets routes from the static routes, BGP neighbors, and DHCP clients that have its name in `routing_table`. One or more of these must have its name. `routing.policy_routing` sends traffic to the table. */
export type RoutingTable = {
    /** The function of the table. */
    description?: string;
};

/** A route distinguisher (RFC 4364, section 4.2). It is an AS number and a number, `64500:101`, or an IPv4 address and a number, `192.0.2.1:101`. With an AS number of 65535 or less, the maximum of the second number is 4294967295. With a larger AS number or an address, the maximum is 65535. */
export type RouteDistinguisher = `${number}:${number}` | `${IPv4}:${number}`;

/** A route target, which is an extended community (RFC 4360, RFC 5668). Write it as you write a route distinguisher: `64500:101`, or `192.0.2.1:101`. */
export type RouteTarget = `${number}:${number}` | `${IPv4}:${number}`;

/** The VPN routes that a VRF or an EVPN segment accepts, and the targets that its routes contain. */
export type VrfRouteTargets = {
    /** The targets of the VPN routes to accept. The device accepts a route if it has one of these targets. */
    import?: readonly RouteTarget[];
    /** The targets that its routes contain. */
    export?: readonly RouteTarget[];
};

/** An isolated routing table, with the interfaces that route in it. `P` is the policies of the device. */
export type Vrf<P extends string = string> = {
    /** The function of the VRF. */
    description?: string;
    /** Identifies the routes of the VRF in the VPN routes, such as `64500:101`. Thus two VRFs can have the same prefix. Each VRF of the device must have a different one. This field needs `route_targets`. */
    route_distinguisher?: RouteDistinguisher;
    /**
     * Makes the VRF a part of an L3VPN (RFC 4364), such as `{ import: ["64500:101"], export: ["64500:101"] }`. This field needs `route_distinguisher`.
     *
     * All routes of the VRF go with the `export` targets to the BGP neighbors that have `vpnv4` or `vpnv6`. These are the connected routes, the static routes, and the routes from the OSPF or BGP of the VRF. `export_policy` can reject some of them. The VRF accepts the VPN routes that have an `import` target. `import_policy` can reject some of them.
     */
    route_targets?: VrfRouteTargets;
    /** The policy for the VPN routes that the VRF accepts, from `routing.policies`. With it, the VRF accepts only some of the routes that have its `import` targets. The policy checks each of these routes, and the VRF gets the routes that the policy accepts. This field needs `route_targets.import`. */
    import_policy?: P;
    /** The policy for the routes of the VRF that become VPN routes, from `routing.policies`. The policy checks all routes of the VRF. The routes that the policy accepts go out with the `export` targets. This field needs `route_targets.export`. */
    export_policy?: P;
};

/** The routes that one table gets from a different table, through a policy. `F` is the VRFs of the device, and `P` its policies. */
export type VrfImport<F extends string, P extends string> = {
    /** The table that gives the routes: a VRF of `routing.vrfs`, or `main`. */
    from: F | "main";
    /** The table that gets the routes: a VRF of `routing.vrfs`, or `main`. */
    to: F | "main";
    /** The policy that selects the routes for `to`, from `routing.policies`. The policy checks all routes of `from`: connected, static, and learned. The traffic that uses such a route goes out through the interfaces of `from`. */
    policy: P;
};

/** The traffic that a policy routing rule matches. All conditions must be true. The default is all packets. */
export type RoutingRuleMatch<I extends string> = {
    /** The source prefix. */
    src?: Prefix;
    /** The destination prefix. */
    dst?: Prefix;
    /** The port or interface that the traffic comes in on. */
    in_interface?: I;
};

/** One policy routing rule. The table in `routing_table` routes the traffic that the rule matches, and not the main routing table. */
export type RoutingRule<I extends string, T extends string> = {
    /** The function of the rule. */
    description?: string;
    /** The conditions for the traffic. The default is all packets. Thus a rule without conditions must be the last rule. */
    match?: RoutingRuleMatch<I>;
    /** The table that routes the traffic, from `routing.tables`, or `main`. Each rule needs this field. */
    routing_table: T | "main";
    /** The result when `routing_table` has no route for a packet. With `none`, the device discards the packet, because it has no route. With `main`, the main routing table routes the packet. The default is `none`. Do not write this field in a rule that has `main` as its table. */
    fallback?: "none" | "main";
};

/** A standard BGP community, `asn:value`, for example `64500:100`. Each number is from 0 to 65535. */
export type StandardCommunity = `${number}:${number}`;

/** A large BGP community, `asn:function:parameter`, for example `64500:1:6939`. Each number is from 0 to 4294967295. */
export type LargeCommunity = `${number}:${number}:${number}`;

/** A pattern that matches standard communities. At one position, `*` matches all values, such as `64500:*`. */
export type StandardCommunityPattern = `${number | "*"}:${number | "*"}`;

/** A pattern that matches large communities. At one position, `*` matches all values, such as `64500:*:*`. */
export type LargeCommunityPattern = `${number | "*"}:${number | "*"}:${number | "*"}`;

/** A range of AS numbers. It includes `min` and `max`. */
export type AsRange = {
    /** The first AS number, from 0 to 4294967295. */
    min: number;
    /** The last AS number, from 0 to 4294967295. It cannot be less than `min`. */
    max: number;
};

/** An AS number, a range of AS numbers, or a list of them. The rule matches if one item of the list matches. */
export type AsNumbers = number | AsRange | readonly (number | AsRange)[];

/** A list of prefixes. You write the list here, or Circuit gets it from a registry. `circuit diff` and `circuit apply` fetch the prefixes each time. The plan adds and removes them one by one, as it does for all lists. `circuit validate` and Studio do not fetch them. */
export type PrefixSet =
    | {
          /** The prefixes, of IPv4, IPv6, or the two families. Write a list, or a map of prefixes with names. Circuit uses all values of the map. If the platform has a different list for each family, Circuit writes one list for each. */
          prefixes: readonly Prefix[] | Readonly<Record<string, Prefix>>;
      }
    | {
          /** The registry query that `diff` and `apply` use to fetch the prefixes. If the answer is empty, or has more than 100,000 prefixes, Circuit stops before it sends data to the device. */
          source: {
              /** The registry that gives the prefixes. */
              registry: "ripe-stat";
              /** The object to find in the registry, for example `AS64501`. */
              query: string;
              /** The family of prefixes to keep. */
              family: Family;
          };
      };

/** The conditions on a route. All conditions must be true. An empty match is true for all routes. `S` is the prefix sets of the device. */
export type RouteMatch<S extends string> = {
    /** Only the routes of this family. */
    family?: Family;
    /** Only the route to this prefix. A longer prefix in it does not match. */
    prefix?: Prefix;
    /** The prefix of the route is one of the prefixes in this set, or a longer prefix in one of them. The set is from `routing.prefix_sets`. A set that contains `10.0.0.0/8` also matches `10.1.0.0/16`. */
    prefix_set?: S;
    /** The prefix length is in this range, from 0 to 128. The range includes `min` and `max`. */
    prefix_length?: {
        /** The shortest length. */
        min?: number;
        /** The longest length. */
        max?: number;
    };
    /** The length of the AS path is in this range. The range includes `min` and `max`. The count includes all ASes, also prepended ASes. */
    as_path_length?: {
        /** The shortest path. */
        min?: number;
        /** The longest path. */
        max?: number;
    };
    /** The AS path contains one of these ASes, at a position in the path. Thus the route came from that AS or through it. An example is `presets.bogon_asns`. */
    as_path_contains?: AsNumbers;
    /** The first AS of the path is one of these. This is the AS of the neighbor that sent the route. */
    first_as?: AsNumbers;
    /** The last AS of the path is one of these. This is the AS that originated the route (RFC 6811). */
    origin_as?: AsNumbers;
    /** The RPKI origin validation state of the route. */
    rpki?: "valid" | "invalid" | "not-found";
    /** The route has this standard community, `asn:value`, or one of a list. A position can be `*`, such as `64500:*`. */
    standard_community?: OneOrMore<StandardCommunityPattern>;
    /** The route has this large community, `asn:function:parameter`, or one of a list. A position can be `*`, such as `64500:1:*`. */
    large_community?: OneOrMore<LargeCommunityPattern>;
};

/** The changes to a route. In the communities to remove, `*` matches all values of a part, such as `64500:*:*`. */
export type RouteSet = {
    /** The preference between routes to the same prefix in your AS. The device uses the route with the highest value. */
    local_pref?: number;
    /** The multi-exit discriminator (MED) that the neighbor gets. The neighbor uses the route with the lowest value. */
    med?: number;
    /** Prepend your AS to the path this number of times, from 1 to 16. This makes the path longer. On RouterOS, the maximum is 15. */
    prepend?: number;
    /** Replace the standard communities of the route with these. */
    standard_communities?: readonly StandardCommunity[];
    /** Add these standard communities. */
    add_standard_communities?: readonly StandardCommunity[];
    /** Remove the standard communities that match these. A position can be `*`. */
    remove_standard_communities?: readonly StandardCommunityPattern[];
    /** Replace the large communities of the route with these. */
    large_communities?: readonly LargeCommunity[];
    /** Add these large communities. */
    add_large_communities?: readonly LargeCommunity[];
    /** Remove the large communities that match these. A position can be `*`. */
    remove_large_communities?: readonly LargeCommunityPattern[];
    /** The next hop of the route. */
    next_hop?: IP;
    /** The source address for the traffic that the device sends along the route, with or without its length. It does not change the traffic that the device forwards. It applies only to routes of the same family as the address. */
    preferred_source?: HostAddress;
    /** Discard the traffic to the route on this device. The device does not forward it. */
    blackhole?: true;
};

/** A route policy rule that runs a different policy, and contains no other fields: `{ call: "exchange-import" }`. */
export type CallRule<P extends string> = {
    /** The policy to run here, from `routing.policies`. If that policy accepts or rejects a route, the policy stops for that route. All other routes go to the next rule, with the changes from that policy. To call the policy only for some routes, put the condition in that policy. */
    call: P;
    /** A call rule contains no other fields. */
    communities?: never;
};

/** A route policy rule. `if` selects the routes, `set` changes them, and `then` accepts or rejects them. The rule must have `then`, `set`, or the two fields. */
export type RouteRule<S extends string> = {
    /** The text that the device shows with the rule. */
    description?: string;
    /** The routes that the rule applies to. Without this field, the rule applies to all routes. */
    if?: RouteMatch<S>;
    /** The changes to a route that matches. Without `then`, the route goes to the next rule with these changes. */
    set?: RouteSet;
    /** The result for a route that matches, after `set`. The route is accepted or rejected, and the policy stops for it. Without `then`, the route goes to the next rule. */
    then?: "accept" | "reject";
    /** A rule that calls a different policy contains no other fields. */
    call?: never;
    /** A communities rule contains no other fields. */
    communities?: never;
};

/**
 * One step of a route policy, as data. The condition comes first:
 *
 * - `{ if: { prefix_set: "bogons" }, then: "reject" }` rejects the routes that match. Without `if`, a rule applies to all routes: `{ then: "accept" }`.
 * - `{ if: { prefix: "0.0.0.0/0" }, set: { local_pref: 110 }, then: "accept" }` changes the routes, and then accepts them.
 * - `{ if: { ... }, set: { local_pref: 300 } }` changes the routes, and they go to the next rule.
 * - `{ call: "other-policy" }` runs one of `routing.policies`, and contains no other fields.
 * - `{ communities: "import" }` or `{ communities: "export" }` writes the rules from the `communities` of the network here. Circuit writes them for the neighbors that use the policy. You can write it only if the network has `communities`.
 */
export type PolicyRule<P extends string, S extends string, Net extends NetworkFacts = AnyFacts> =
    | CallRule<P>
    | RouteRule<S>
    | (Net["communities"] extends true
          ? CommunitiesRule<Net["requests"]>
          : { communities: "permitted only if circuit.ts has communities" });

const RULE_KEYS = Object.keys(ROUTE_RULE);
const MATCH_KEYS = Object.keys(ROUTE_MATCH);
const SET_KEYS = Object.keys(ROUTE_SET);
const COMMUNITIES_RULE: Record<string, string[]> = {
    import: Object.keys(COMMUNITIES_IMPORT).filter((k) => k !== "communities"),
    export: Object.keys(COMMUNITIES_EXPORT).filter((k) => k !== "communities"),
};

const wrongKeys = (written: string[], takes: string[]) =>
    written
        .filter((k) => !takes.includes(k))
        .map((k) => {
            const hint = closest(k, takes);
            return hint ? `${k} (the nearest name is ${hint})` : k;
        });

export function policyRuleProblem(rule: unknown): string | undefined {
    if (!rule || typeof rule !== "object" || Array.isArray(rule))
        return `${JSON.stringify(rule)} is not a rule. A rule is { if, set, then }, or { call }.`;
    const r = rule as Record<string, unknown>;
    const keys = Object.keys(r);
    if ("communities" in r) {
        const takes = COMMUNITIES_RULE[r.communities as string];
        if (!takes) return `communities must be import or export, and not ${JSON.stringify(r.communities)}.`;
        const more = wrongKeys(
            keys.filter((k) => k !== "communities"),
            takes
        );
        return more.length
            ? `a communities ${r.communities as string} rule has no ${more.join(", ")}. It accepts: ${takes.join(", ")}.`
            : undefined;
    }
    if ("call" in r) {
        if (typeof r.call !== "string") return "call must be the name of a policy.";
        const more = keys.filter((k) => !Object.hasOwn(CALL_RULE, k));
        return more.length ? `a call rule contains no other fields, but this one has ${more.join(", ")}.` : undefined;
    }
    const wrong = wrongKeys(keys, RULE_KEYS);
    if (wrong.length) return `a rule has no ${wrong.join(", ")}. It accepts: ${RULE_KEYS.join(", ")}, or only call.`;
    const then: readonly unknown[] = ACTIONS.policy;
    if (r.then !== undefined && !then.includes(r.then)) {
        const hint = typeof r.then === "string" ? closest(r.then, ACTIONS.policy) : undefined;
        return `then must be accept or reject, and not ${JSON.stringify(r.then)}.${hint ? ` The nearest value is ${hint}.` : ""}`;
    }
    if (r.then === undefined && r.set === undefined) return "the rule has no effect. It must have then, set, or the two fields.";
    const match = wrongKeys(Object.keys((r.if as object | undefined) ?? {}), MATCH_KEYS);
    if (match.length) return `if has no ${match.join(", ")}. It accepts: ${MATCH_KEYS.join(", ")}.`;
    const set = wrongKeys(Object.keys((r.set as object | undefined) ?? {}), SET_KEYS);
    return set.length ? `set has no ${set.join(", ")}. It accepts: ${SET_KEYS.join(", ")}.` : undefined;
}

/**
 * The routing of a device. The type parameters are the names that the device declares:
 *
 * - `P`: the policies
 * - `S`: the prefix sets
 * - `G`: the neighbor groups
 * - `T`: the tables
 * - `F`: the VRFs
 * - `A`: the admin groups
 * - `I`: the ports and interfaces
 *
 * `Part` is true in a part, where BGP has only the fields that the part adds. `Net` is the settings of the network.
 */
export type Routing<
    P extends string,
    S extends string,
    G extends string,
    T extends string,
    F extends string,
    I extends string,
    A extends string,
    Part extends boolean = false,
    Net extends NetworkFacts = AnyFacts,
> = {
    /** The ID that shows this router to its neighbors. */
    router_id?: IP;
    /** The routing tables that the device has together with the main routing table, by name. A name cannot be `main` or the name of a VRF. */
    tables?: Named<T, RoutingTable>;
    /** The isolated routing tables with the interfaces that route in them, by name. */
    vrfs?: Named<F, Vrf<NoInfer<P>>>;
    /** The routes that a VRF or the main routing table gets from a different table, each through a policy. For example, the VRF of a tenant gets the default route of the main routing table. The main routing table gets the prefixes of the tenant. */
    vrf_imports?: readonly VrfImport<NoInfer<F>, NoInfer<P>>[];
    /** The rules, in sequence, that route the traffic that they match through a different table. For example, the traffic from one address block can use the default route of a different transit. The first rule that matches applies. The main routing table routes the traffic that no rule matches. */
    policy_routing?: Ordered<RoutingRule<I, NoInfer<T>>>;
    /** The routes that you write manually. Their sequence has no effect. */
    static_routes?: readonly StaticRoute<I, NoInfer<F>, NoInfer<T>>[];
    /** The BGP sessions and the routes that they exchange. In a part, write only the fields that the part adds, such as its neighbor groups and neighbors. */
    bgp?: Part extends true ? Partial<Bgp<NoInfer<P>, G, NoInfer<T>, NoInfer<F>, Net>> : Bgp<NoInfer<P>, G, NoInfer<T>, NoInfer<F>, Net>;
    /** The OSPF areas and interfaces, in the main routing table or in one VRF. */
    ospf?: Ospf<I, NoInfer<F>>;
    /** IS-IS, in the main routing table only. */
    isis?: Isis<I, NoInfer<P>>;
    /** MPLS, in the main routing table only, such as `{ ldp: { lsr_id: "192.0.2.1", interfaces: ["100g-1", "100g-2"] } }`. */
    mpls?: Mpls<I, NoInfer<P>, A>;
    /** The BFD timers for all BFD sessions on the device: BGP, OSPF, IS-IS, and static routes. Use the same timers at the two ends of a link. The default is the default of the platform. Junos has no default, and thus Circuit writes 300 ms there. */
    bfd?: Bfd;
    /** The RPKI validators that the device uses for route origin validation. */
    rpki?: readonly RpkiServer[];
    /** The route policies, by name. Each policy is a list of rules in sequence, and you write the full list in one location. The first rule runs first. If no rule accepts a route, the device rejects the route. */
    policies?: Named<P, Ordered<PolicyRule<NoInfer<P>, NoInfer<S>, Net>>>;
    /** The prefix sets that the policies match, by name. */
    prefix_sets?: Named<S, PrefixSet>;
};
