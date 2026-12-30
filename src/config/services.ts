import type { HostAddress, IP, IPv4, IPv6, MacAddress, Prefix } from "./common";
import type { IpsecEsp, IpsecIke } from "./interfaces";
import type { RadiusServer } from "./system";

/** An address that a DHCP server keeps for one client. */
export type Reservation = {
    /** The address for the client. */
    address: IP;
    /** The MAC address of the client. */
    mac: MacAddress;
    /** The person or the device that uses the address. On Junos, a static binding cannot contain this text. Thus it is only documentation there. */
    description?: string;
};

/** A DHCP server for one IPv4 network. `F` is the VRFs of the device. */
export type DhcpServer<I extends string, F extends string = string> = {
    /** The port or interface where the server replies. */
    interface: I;
    /** The IPv4 network of the clients. For an IPv6 network, use `dhcpv6_server`. */
    network: Prefix;
    /** The default gateway for the clients. */
    gateway: IP;
    /** The DNS resolvers for the clients. */
    dns?: readonly IP[];
    /** The first and the last address for the clients. */
    pool: readonly [IP, IP];
    /** The time of a lease, in seconds. */
    lease_time?: number;
    /** The addresses that the server keeps for specified MAC addresses. */
    reservations?: readonly Reservation[];
    /** The RADIUS servers, in sequence, as in `pppoe_server`. The device sends the MAC address of each client to them. The client gets a lease only after a server accepts it (RFC 2865). The servers also get the accounting of each lease (RFC 2866). If you do not write this field, all clients get a lease. */
    radius?: readonly RadiusServer<F>[];
    /** The time between two accounting reports of a lease, in seconds, 60 or more (RFC 2869). If you do not write it, the device sends reports only at the start and the end of a lease. Use it only with `radius`. */
    acct_interim_interval?: number;
    /** The address of a relay agent (`giaddr`, RFC 2131). The relay puts this address in each request that it forwards. The server then replies only to the requests of that relay, which come in on `interface`. `network` is then the network of the clients behind the relay. If you do not write this field, the server is for the clients on `interface`. */
    relay?: IPv4;
};

/** The prefixes that a DHCPv6 server delegates to routers, such as the router of a customer (IA_PD, RFC 9915). */
export type PrefixDelegation = {
    /** The prefix that contains all delegated prefixes, for example `2001:db8:100:8000::/49`. Write it without bits after its length. */
    pool: Prefix;
    /** The length of each delegated prefix, for example 56. It must be longer than the length of `pool`. The maximum is 128. */
    prefix_length: number;
};

/** A DHCPv6 server on one interface (RFC 9915). It must have `pool`, `prefix_delegation`, or `dns`. If it has only `dns`, it gives hosts only the other settings, such as DNS servers (stateless DHCPv6). `F` is the VRFs of the device. */
export type Dhcpv6Server<I extends string, F extends string = string> = {
    /** The port or interface where the server replies. */
    interface: I;
    /** The first and the last address for the hosts (IA_NA), in an IPv6 network of `interface`. If `ipv6_ra` has `managed: true`, hosts send a request for an address. */
    pool?: readonly [IPv6, IPv6];
    /** The prefixes for routers that send a request. */
    prefix_delegation?: PrefixDelegation;
    /** The DNS servers for the hosts. If `ipv6_ra` has `other_config: true`, hosts that make their addresses send a request for these servers. */
    dns?: readonly IPv6[];
    /** The time that an address or a prefix is valid, in seconds. It is an integer, more than 0. */
    lease_time?: number;
    /**
     * The RADIUS servers, in sequence, as in `dhcp_server`. The device sends the MAC address in the DUID of each client to them. The client gets an address or a prefix only after a server accepts it (RFC 2865). The servers also get the accounting of each client (RFC 2866).
     *
     * RADIUS can send a prefix for a client (Delegated-IPv6-Prefix, RFC 4818). This prefix replaces the prefix from `prefix_delegation`. If you do not write `radius`, all clients get an address or a prefix.
     */
    radius?: readonly RadiusServer<F>[];
    /** The time between two accounting reports of a lease, in seconds, 60 or more (RFC 2869). If you do not write it, the device sends reports only at the start and the end of a lease. Use it only with `radius`. */
    acct_interim_interval?: number;
};

/** A relay that sends DHCP requests from an interface to servers in a different network. */
export type DhcpRelay<I extends string> = {
    /** The port or interface that receives the requests. */
    interface: I;
    /** The servers that get the requests, in sequence of preference. */
    servers: readonly IP[];
    /**
     * Adds the Relay Agent Information option (Option 82, RFC 3046) to each request that the relay forwards to an IPv4 server. `servers` must contain an IPv4 server. The default is off.
     *
     * The option contains an Agent Circuit ID for the line of the request, and an Agent Remote ID. The platform sets the value of each. Thus a server can identify a client by its line. RADIUS can do the same with the `Agent-Circuit-Id` of RFC 4679.
     */
    relay_agent_information?: true;
};

/** UPnP for hosts behind the source NAT of the device, such as game consoles. A host can open ports on the device for traffic from the external network. */
export type Upnp<I extends string> = {
    /** The ports and interfaces that receive the UPnP requests of the hosts. */
    internal: readonly I[];
    /** The port or interface where the external network connects to the open ports. */
    external: I;
    /** The external address that the device gives to the hosts. If this address is not the address of `external`, write this field. For example, source NAT can use a different address for all egress traffic. The default is the address of `external`. */
    external_address?: IP;
};

/** The /64 prefixes that a PPPoE server gives to its sessions, one for each session. */
export type SessionPrefixes = {
    /** The prefix that contains all the /64 prefixes, for example `2001:db8:100:1000::/52`. Its length must be shorter than /64. There must be no overlap with the pool of `prefix_delegation`. */
    pool: Prefix;
};

/**
 * A PPPoE server (RFC 2516) for subscribers, such as the homes behind an OLT. The RADIUS servers authenticate each subscriber by name and password (RFC 2865), and get the accounting (RFC 2866).
 *
 * - The address of a subscriber comes from RADIUS. If RADIUS does not send one, it comes from `pool`.
 * - The IPv6 prefix of a subscriber comes from RADIUS. If RADIUS does not send one, it comes from `prefix_delegation`.
 * - The rate of a subscriber comes from RADIUS.
 *
 * The subscribers are only in RADIUS. Circuit does not write local users or rates, and removes those that it finds.
 */
export type PppoeServer<I extends string, F extends string = string, IS extends string = string> = {
    /** The ports and interfaces where subscribers connect. */
    interfaces: readonly I[];
    /** The service name of the server (RFC 2516), such as the name of the network. If a client sends a request for a different name, the server does not reply. Two servers on one interface must have different names. If you do not write this field, the server replies to all clients. */
    service_name?: string;
    /** The address of the server in all sessions. It must not be in `pool`. */
    local_address: IPv4;
    /** The first and the last address for subscribers without an address from RADIUS. */
    pool: readonly [IPv4, IPv4];
    /** The DNS resolvers for the subscribers. */
    dns?: readonly IPv4[];
    /** The size of the largest packet in a session, 576 to 1492 bytes. RFC 2516 sets the maximum. If you do not write it, the platform selects a value, and Circuit shows a warning. */
    mtu?: number;
    /** The RADIUS servers, in sequence. If a server does not reply, the device tries the next server. */
    radius: readonly RadiusServer<F>[];
    /** The time between two accounting reports of a session, in seconds, 60 or more (RFC 2869). If you do not write it, the interval comes from RADIUS. Without an interval, the device sends reports only at the start and the end of a session. */
    acct_interim_interval?: number;
    /** Lets the RADIUS servers end a session, or change it, for example its rate. The servers use UDP port 3799 (RFC 5176). The default is off. */
    dynamic_authorization?: true;
    /** The IPv6 prefixes for the routers of subscribers, as in `dhcpv6_server`. A router sends its DHCPv6 request through its session, which uses IPv6CP (RFC 5072). RADIUS can send a prefix for a subscriber (Delegated-IPv6-Prefix, RFC 4818), which replaces the prefix from this pool. If you do not write this field, only those subscribers get a prefix. */
    prefix_delegation?: PrefixDelegation;
    /** A /64 for the subscriber side of each session. The server announces it in router advertisements, and the router of the subscriber makes its address from it (SLAAC, RFC 4862). RADIUS can send a /64 for a subscriber (Framed-IPv6-Prefix, RFC 3162), which replaces the /64 from this pool. If you do not write this field, only those subscribers get a /64. */
    slaac?: SessionPrefixes;
    /** The interface set for the interfaces of the sessions, from `firewall.interface_sets`. An interface is in the set while its session is active. Thus a firewall rule with `in_interface_set` or `out_interface_set` matches all subscribers. The interface of a session gets its name only when the session starts. */
    interface_set?: IS;
};

/** The traffic between a local prefix and the address of a client, in the two directions. It is one of the traffic selectors of a remote access client (RFC 7296 §2.9). */
export type RemoteAccessSelector = {
    /** The local prefix, which contains the hosts that clients connect to. With `0.0.0.0/0`, all IPv4 traffic of a client goes through the tunnel. */
    local_prefix: `${IPv4}/${number}`;
};

/** The authentication of users. RADIUS servers authenticate them with EAP, or the device authenticates them with a certificate. Write only one of the two. */
export type RemoteAccessUsers<F extends string, C extends string> =
    | {
          /**
           * The RADIUS servers, in sequence. If a server does not reply, the device tries the next server.
           *
           * The device forwards the EAP messages of each user to them (RFC 3579). Thus the servers select the EAP method, such as EAP-MSCHAPv2 or EAP-TLS (RFC 7296 §2.16). The servers also get the accounting of each session (RFC 2866).
           */
          radius: readonly RadiusServer<F>[];
          ca_certificate?: never;
      }
    | {
          /** The CA that signs the certificates of users. It is one of `system.certificates`, without its private key. The device accepts all certificates that this CA signed. Thus give a `crl_url` to the CA, and revoke the certificate of a user there. */
          ca_certificate: C;
          radius?: never;
      };

/**
 * IPsec remote access (RFC 7296 §1.1.3 and §2.19) for laptops and phones, which can connect from all locations. For one peer with a constant address, use a tunnel.
 *
 * 1. The client starts IKEv2 to `local_address`.
 * 2. The device authenticates with `certificate`.
 * 3. The user authenticates with EAP through `radius`, or with a certificate that `ca_certificate` signed.
 * 4. The client sends a request for an address in a configuration payload (RFC 7296 §3.15).
 * 5. The device gives an address from `pool` and the DNS servers in `dns`.
 * 6. ESP encrypts the traffic between that address and `traffic_selectors`.
 */
export type IpsecRemoteAccess<F extends string = string, C extends string = string> = {
    /** The text that the device shows with the remote access. */
    description?: string;
    /** The local address that the clients connect to, with or without its length. */
    local_address: HostAddress;
    /** The first and the last address for the clients, one for each client (INTERNAL_IP4_ADDRESS, RFC 7296 §3.15.1). The pool cannot contain `local_address`. There must be no overlap with the pool of a different remote access. */
    pool: readonly [IPv4, IPv4];
    /** The DNS servers for the clients (INTERNAL_IP4_DNS, RFC 7296 §3.15.1). The default is no servers. */
    dns?: readonly IPv4[];
    /** The traffic that a client can send through the tunnel: between its address and each `local_prefix`. If a client sends a request for more, for example for all its traffic, it gets only these selectors (RFC 7296 §2.9). */
    traffic_selectors: readonly RemoteAccessSelector[];
    /** The algorithms and the lifetime of the IKE SA. */
    ike: IpsecIke;
    /** The algorithms and the lifetime of the ESP SA. */
    esp: IpsecEsp;
    /** The certificate of the device: one of `system.certificates`, with its private key. The device signs with it. The clients compare it with the CA that signed it, and with the name that they connect to. This signature is mandatory also when users authenticate with EAP (RFC 7296 §2.16). */
    certificate: C;
} & RemoteAccessUsers<F, C>;

/**
 * The services that the device gives to hosts.
 *
 * - `I` is the ports and interfaces of the device.
 * - `F` is the VRFs of the device.
 * - `IS` is the interface sets of the device.
 * - `C` is the certificates of the device.
 */
export type Services<I extends string, F extends string = string, IS extends string = string, C extends string = string> = {
    /** The DHCP servers by name, one for each network. */
    dhcp_server?: Record<string, DhcpServer<I, F>>;
    /** The DHCPv6 servers by name, one for each interface. */
    dhcpv6_server?: Record<string, Dhcpv6Server<I, F>>;
    /** The DHCP relays by name. */
    dhcp_relay?: Record<string, DhcpRelay<I>>;
    /** The PPPoE servers for subscribers, by name. */
    pppoe_server?: Record<string, PppoeServer<I, F, IS>>;
    /** The IPsec remote access for laptops and phones, by name. */
    ipsec_remote_access?: Record<string, IpsecRemoteAccess<F, C>>;
    /** Replies to the DNS queries of other hosts, with the data from `system.dns.servers`. The default is off. */
    dns_server?: true;
    /**
     * DNS64 (RFC 6147), for a name that has only IPv4 addresses. This field needs `dns_server`. The default is off.
     *
     * A host sends a query for the IPv6 addresses of the name. The DNS server then puts each IPv4 address of the name in `prefix`, and replies with the result. A NAT64 rule translates these addresses (`then: "nat64"`). If the name has IPv6 addresses, the host gets those addresses.
     */
    dns64?: {
        /** The NAT64 prefix that the DNS server uses to make the addresses (RFC 6052), for example the well-known `64:ff9b::/96`. It is the `if.dst` of the NAT64 rule that translates them. */
        prefix: `${IPv6}/${number}`;
    };
    /**
     * Replies to the time queries of other hosts. The default is off.
     *
     * On Raisecom ROS, the switch always replies to these queries while it gets the time from `system.ntp`. No setting can stop this. Thus this field is only documentation there: Circuit writes no command for it, and shows a warning if you do not write it.
     */
    ntp_server?: true;
    /** Lets the hosts behind source NAT open their ports. The default is off. */
    upnp?: Upnp<I>;
};
