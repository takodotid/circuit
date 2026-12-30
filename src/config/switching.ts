import type { Family, Limit, Named, OneOrMore, Ordered, Prefix } from "./common";
import type { Ports, Protocol } from "./firewall";
import type { RouteDistinguisher, VrfRouteTargets } from "./routing";

/** A secondary VLAN of a private VLAN (RFC 5517). Its hosts are in the subnet of the primary VLAN, but layer 2 isolates them. */
export type PrivateVlan<V extends string> = {
    /** The primary VLAN, from `switching.vlans`. Its access ports, its trunks, and its VLAN interface are promiscuous: they connect to all hosts of its secondary VLANs. */
    primary: V;
    /** The type of the secondary VLAN. With `isolated`, a host can connect to the promiscuous ports only. A primary VLAN has a maximum of one isolated VLAN. With `community`, a host can also connect to the other hosts of this VLAN. */
    type: "isolated" | "community";
};

/** A VPLS in which BGP finds the PEs, with the field names of the OpenConfig network instance. With `site_id`, BGP also configures the pseudowires (RFC 4761). With `vpls_id`, LDP configures them (RFC 6074). All PEs of one VPLS use the same one of these two fields. */
export type Vpls = {
    /** Identifies the BGP routes of the VPLS, such as `64500:300`, and isolates them from the routes of other VPNs. Each VRF and each VPLS of the device must have a different one. */
    route_distinguisher: RouteDistinguisher;
    /** The PEs that the VLAN joins, such as `{ import: ["64500:300"], export: ["64500:300"] }`. The device makes a pseudowire to each PE that has a VPLS route with an `import` target. The VPLS route of the device contains the `export` targets. */
    route_targets: VrfRouteTargets;
} & (
    | {
          /** The number of this PE in the VPLS, from 1 to 65535. This is its VE ID (RFC 4761, section 3.2.1), or `site-id` in OpenConfig. With this field, BGP also configures the pseudowires. Each PE of the VPLS must have a different number. */
          site_id: number;
          vpls_id?: never;
      }
    | {
          /** The ID of the VPLS, which is the same on all its PEs. This is its VPLS-id (RFC 4762, section 6.1.1). Write it as a route distinguisher, such as `64500:300`. With this field, BGP only finds the PEs (RFC 6074). LDP configures each pseudowire with the Generalized PWid FEC (RFC 8077, section 6.2). */
          vpls_id: RouteDistinguisher;
          site_id?: never;
      }
);

/** A VLAN. Its key in `switching.vlans` is its name. `Untrusted` is true when the network enables the check `untrusted_vlans`. The field `untrusted` needs this check. `V` is the VLAN names of the device. */
export type Vlan<Untrusted extends boolean = true, V extends string = string> = {
    /** The VLAN ID on the cable, from 1 to 4094. Two VLANs on a device cannot have the same ID. */
    id: number;
    /** The function of the VLAN. Raisecom, FortiOS, and EOS have no description for a VLAN, and Circuit does not write it there. Thus you can use the same VLAN on all platforms. */
    description?: string;
    /**
     * The traffic of the VLAN comes directly from an external network. Examples are a transit, an exchange, the link to an ISP, or the native VLAN of one of these. The check `untrusted_vlans` uses this field, and Circuit does not send it to the device. Write it on all devices that declare the VLAN.
     *
     * You can write this field only if the `circuit()` of the network enables `untrusted_vlans`. If it does not, the editor shows an error and `circuit validate` stops.
     */
    untrusted?: Untrusted extends true ? true : "permitted only if circuit.ts enables the check untrusted_vlans";
    /** Makes this VLAN a secondary VLAN of a private VLAN (RFC 5517). Only access ports can be in it. A trunk transmits its primary VLAN, and the VLAN interface of the gateway is also on the primary VLAN. A QinQ port cannot use it. */
    private_vlan?: PrivateVlan<V>;
    /**
     * Makes the VLAN a VPLS across the MPLS core in which BGP finds the PEs. An example is `{ route_distinguisher: "64500:300", route_targets: { import: ["64500:300"], export: ["64500:300"] }, site_id: 1 }`. The VPLS needs `routing.mpls`, and a BGP neighbor with `l2vpn-vpls` in its `address_families`.
     *
     * The device makes a pseudowire to each PE of the VPLS. As an alternative, you can write one pseudowire for each PE in `interfaces.pseudowire`. Each pseudowire is a port of the VLAN, and it transmits the frames without the VLAN tag (raw mode, RFC 4448). A frame from one pseudowire does not go out through a different pseudowire.
     */
    vpls?: Vpls;
};

/** A range of VLAN IDs. It includes `min` and `max`. */
export type VlanRange = {
    /** The first VLAN ID, from 1 to 4094. */
    min: number;
    /** The last VLAN ID, from 1 to 4094. It cannot be less than `min`. */
    max: number;
};

/**
 * The packets that an ACL rule applies to. All conditions must be true.
 *
 * `vlan`, `src`, and `dst` each accept a list. If the platform has no lists, Circuit writes one rule for each combination. The sequence is `vlan` first, then `src`, and then `dst`. A packet cannot have a source and a destination of different families. Thus Circuit does not write such a combination. If there is no other combination, the rule is an error.
 */
export type AclMatch<V extends string> = {
    /** Only the packets of this family. */
    family?: Family;
    /** The IP protocol. This is a name, or a number from 0 to 255 from the protocol numbers of IANA, such as 41 for IPv6 in IPv4. If the protocol has a name, write the name: `tcp`, and not 6. */
    protocol?: Protocol | number;
    /** The source prefix, or a list. The rule matches if one item of the list matches. */
    src?: OneOrMore<Prefix>;
    /** The destination prefix, or a list. The rule matches if one item of the list matches. */
    dst?: OneOrMore<Prefix>;
    /** The source port, or a list. The rule matches if one item of the list matches. */
    src_port?: Ports;
    /** The destination port, or a list. The rule matches if one item of the list matches. */
    dst_port?: Ports;
    /** Only the packets in this VLAN, or in one VLAN of a list, from `switching.vlans`. */
    vlan?: OneOrMore<V>;
};

/** A stateless rule that the hardware applies where the traffic comes in, before routing. The condition comes first: `{ if: { vlan: "ix", src: "10.0.0.0/8" }, then: "drop" }`. Without `if`, the rule applies to all packets. */
export type AclRule<V extends string> = {
    /** The text that the device shows with the rule. */
    description?: string;
    /** The packets that the rule applies to. The default is all packets. */
    if?: AclMatch<V>;
    /** The result for a packet that matches. */
    then: "accept" | "drop";
    /** The maximum rate of the accepted traffic. The device discards the traffic above this rate. On RouterOS, it did not limit the traffic that the CPU routes. */
    rate?: Limit;
};

/** Spanning tree on all switched ports. A port can have a different setting. */
export type Stp = {
    /** The version of spanning tree. Without this field, RouterOS and Junos run RSTP. On VRP, EOS, and Raisecom ROS, Circuit then writes no mode, and the device runs its default. That default is MSTP on VRP and EOS. Raisecom ROS accepts only `mstp`, and EOS accepts `rstp` or `mstp`. */
    mode?: "stp" | "rstp" | "mstp";
    /** The bridge priority, from 0 to 61440 in steps of 4096. The switch with the lowest priority becomes the root bridge. */
    priority?: number;
};

/** The layer 2 settings that all ports use. `V` is the VLAN names of the device, `A` its ACL names, and `I` its ports and interfaces. `Untrusted` is true when the network enables `untrusted_vlans`. */
export type Switching<V extends string, A extends string, I extends string, Untrusted extends boolean = true> = {
    /** The VLANs, by name. Ports, LAGs, and VLAN interfaces use these names. */
    vlans?: Named<V, Vlan<Untrusted, NoInfer<V>>>;
    /** The VLAN IDs that the device keeps for internal use, such as `{ min: 4000, max: 4063 }`. A VLAN of `switching.vlans` cannot be in this range. VRP uses one VLAN of this range for each routed port. Thus a VRP device with a routed port needs this field. A platform without this setting rejects the field. */
    reserved_vlans?: VlanRange;
    /** Spanning tree on all switched ports. A port can have a different setting. Without this field, spanning tree is off. However, EOS rejects switched ports without this field. Thus, on EOS, write `stp: {}`. */
    stp?: Stp;
    /** DHCP snooping: a switched port discards the messages of DHCP servers, such as offers, unless the port has `dhcp_trusted`. Thus a host cannot be a DHCP server for IPv4. This field does not apply to DHCPv6. */
    dhcp_snooping?: true;
    /**
     * Dynamic ARP inspection: a switched port discards an ARP packet if DHCP snooping has no record of its sender. The record shows that a DHCP server gave the sender that MAC address and IPv4 address. Thus a host cannot answer ARP for the address of a different host.
     *
     * A port with `dhcp_trusted` accepts all ARP packets. A host with a manual address needs such a port. This field needs `dhcp_snooping`.
     */
    arp_inspection?: true;
    /** RA guard (RFC 6105): a switched port discards IPv6 router advertisements, unless the port has `ra_trusted`. Thus a host cannot become the gateway. */
    ra_guard?: true;
    /** Advertise and learn neighbors with LLDP. With `true`, all ports run LLDP. With `{ interfaces: [...] }`, only the ports and interfaces in the list run it. A port can have a different setting. */
    lldp?:
        | true
        | {
              /** The ports and interfaces that run LLDP. */
              interfaces: readonly I[];
          };
    /** The hardware ACLs, by name. A port uses an ACL with `ingress_acl`. Each ACL is a list of rules in sequence, and you write the full list in one location. The first rule runs first. */
    acls?: Named<A, Ordered<AclRule<NoInfer<V>>>>;
};
