---
description: The RFC, IANA list, or published practice behind each feature Circuit writes or checks.
---

# Standards

The [feature matrix](/reference/platforms#feature-matrix) shows which platforms have each feature.

- **In model** is the field, preset, or check you write. Some take [their names](#field-names) from OpenConfig or another RFC.
- **Practice** marks a published practice or an Informational RFC, not a standard.

Each RFC's status is as the RFC Editor listed it on 2026-11-01.

## Routing

### BGP

| Feature                                                        | Standard                                                                                           | In model                                                             |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| BGP-4                                                          | RFC 4271                                                                                           | `routing.bgp`                                                        |
| BGP between a VRF and a customer router                        | RFC 4364, section 7, without MPLS                                                                  | neighbor `vrf`                                                       |
| Routes one VRF takes from another                              | Practice: OpenConfig `inter-instance-policies`                                                     | `routing.vrf_imports`                                                |
| Route aggregation                                              | RFC 4271                                                                                           | `routing.bgp.aggregates`                                             |
| Default route to one neighbor                                  | Practice: OpenConfig BGP model, `send-default-route`                                               | neighbor `send_default_route`                                        |
| Multiprotocol BGP, IPv6 routes                                 | RFC 4760, RFC 2545                                                                                 | neighbor `address_families`                                          |
| 4-byte AS numbers                                              | RFC 6793                                                                                           | `network.asn`, `remote_as`                                           |
| BGP roles, route leak prevention                               | RFC 9234                                                                                           | neighbor `role`                                                      |
| BGP filters: prefix lengths, max prefixes, community scrubbing | BCP 194 (RFC 7454)                                                                                 | `presets.bgp_sanity`, `max_prefixes`, `{ communities: "import" }`    |
| Standard communities                                           | RFC 1997                                                                                           | policy `standard_community`, `*_standard_communities`                |
| Large communities                                              | RFC 8092                                                                                           | policy `large_community`, `*_large_communities`                      |
| AS path matches: the first AS, the origin AS                   | RFC 4271, RFC 6811 (origin AS)                                                                     | policy `as_path_contains`, `first_as`, `origin_as`, `as_path_length` |
| Bogon AS numbers                                               | Practice: NLNOG BGP Filter Guide, from the IANA special-purpose (RFC 7249) and reserved AS numbers | `presets.bogon_asns`                                                 |
| Community scheme: tags and requests                            | Practice: RFC 8195 (Informational)                                                                 | `circuit({ communities })`, `{ communities }` rules                  |
| Community catalog for looking glasses                          | Practice: NLNOG Ring looking glass format                                                          | `network.communities`                                                |
| Blackhole on request                                           | Practice: RFC 3882 (Informational)                                                                 | scheme `blackhole`, policy `set.blackhole`                           |
| TCP MD5 on BGP sessions                                        | RFC 2385, obsoleted by RFC 5925 (TCP-AO), which the model doesn't offer                            | neighbor `password`                                                  |
| TTL security (GTSM)                                            | RFC 5082                                                                                           | neighbor `ttl_security`                                              |
| BGP route reflection                                           | RFC 4456                                                                                           | neighbor `route_reflector_client`, `routing.bgp.cluster_id`          |
| BGP confederations                                             | RFC 5065                                                                                           | `routing.bgp.confederation`                                          |
| Graceful restart                                               | RFC 4724                                                                                           | neighbor `graceful_restart`                                          |
| Route origin validation                                        | RFC 6811 (updated by RFC 8481 and RFC 8893)                                                        | policy `rpki` match, `presets.bgp_sanity`                            |
| RPKI to router protocol                                        | RFC 8210                                                                                           | `routing.rpki`                                                       |
| Routing security: filtering                                    | Practice: MANRS action 1                                                                           | `presets.bgp_sanity`, `routing.prefix_sets`                          |

Circuit doesn't use the well-known BLACKHOLE community `65535:666` (RFC 7999). A blackhole request is the network's own large community, `asn:code:0`.

### OSPF

| Feature                                 | Standard                                            | In model                                                 |
| --------------------------------------- | --------------------------------------------------- | -------------------------------------------------------- |
| OSPFv2                                  | STD 54 (RFC 2328)                                   | `routing.ospf`                                           |
| OSPFv3                                  | RFC 5340                                            | `routing.ospf.address_families` with `ipv6`              |
| OSPF in a VRF                           | Practice: OpenConfig network instance               | `routing.ospf.vrf`                                       |
| OSPF stub areas                         | STD 54 (RFC 2328)                                   | area `type: "stub"`, `no_summaries`, `stub_default_cost` |
| OSPF NSSA                               | RFC 3101                                            | area `type: "nssa"`                                      |
| OSPFv2 authentication                   | STD 54 (RFC 2328) for MD5, RFC 5709 for HMAC-SHA    | OSPF interface `authentication`                          |
| OSPF area ranges                        | STD 54 (RFC 2328), section 3.5; RFC 5340 for OSPFv3 | area `ranges`                                            |
| OSPF range cost                         | STD 54 (RFC 2328), section 12.4.3                   | range `cost`                                             |
| OSPF virtual links                      | STD 54 (RFC 2328), section 15; RFC 5340 for OSPFv3  | backbone `virtual_links`                                 |
| OSPF router priority                    | STD 54 (RFC 2328), section 9.4                      | OSPF interface `priority`                                |
| OSPF point-to-multipoint and NBMA links | STD 54 (RFC 2328)                                   | OSPF interface `network`, `neighbors`                    |

### IS-IS

| Feature                                                  | Standard                                     | In model                                                  |
| -------------------------------------------------------- | -------------------------------------------- | --------------------------------------------------------- |
| IS-IS for IP                                             | ISO/IEC 10589, RFC 1195                      | `routing.isis`                                            |
| IS-IS wide metrics                                       | RFC 5305                                     | IS-IS interface `metric`                                  |
| IS-IS for IPv6, in one topology with IPv4                | RFC 5308                                     | `routing.isis.address_families` with `ipv6`               |
| IS-IS for IPv6, in a topology of its own                 | RFC 5120                                     | `routing.isis.multi_topology`                             |
| IS-IS authentication                                     | RFC 5304 for HMAC-MD5, RFC 5310 for HMAC-SHA | `routing.isis.authentication`, a level's `authentication` |
| IS-IS overload bit                                       | ISO/IEC 10589                                | `routing.isis.overload_bit`                               |
| Level 2 routes leaked into level 1, with the up/down bit | RFC 5302                                     | `routing.isis.level2_to_level1`                           |

### MPLS, LDP, and RSVP-TE

| Feature                                                  | Standard                                         | In model                                                          |
| -------------------------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------- |
| MPLS forwarding                                          | RFC 3031, RFC 3032                               | `routing.mpls.ldp.interfaces`                                     |
| LDP                                                      | RFC 5036                                         | `routing.mpls.ldp`                                                |
| LDP for IPv6                                             | RFC 7552                                         | `routing.mpls.ldp.address_families`, `ipv6_transport_address`     |
| LDP sessions over IPv4 with dual-stack neighbors         | RFC 7552, section 6.1.1                          | `routing.mpls.ldp.prefer_ipv4_transport`                          |
| Targeted LDP                                             | RFC 5036, section 2.4.2                          | `routing.mpls.ldp.targets`                                        |
| LDP label policies                                       | RFC 5036, section 1.2                            | `routing.mpls.ldp.import_policy`, `export_policy`, `neighbors`    |
| RSVP-TE tunnels: explicit paths, reserved bandwidth      | RFC 3209                                         | `routing.mpls.rsvp_te`                                            |
| OSPF traffic engineering, which CSPF computes paths from | RFC 3630                                         | OSPF area `traffic_engineering`, tunnel `cspf`                    |
| RSVP-TE secondary paths                                  | OpenConfig `openconfig-mpls-te`                  | tunnel `secondary_paths`                                          |
| RSVP-TE setup and hold priorities                        | RFC 3209, section 4.7                            | tunnel `setup_priority`, `hold_priority`                          |
| Admin groups, which links a computed path keeps to       | RFC 3630, section 2.5.9; RFC 3209, section 4.7.4 | `routing.mpls.rsvp_te.admin_groups`, link and path `admin_groups` |
| RSVP-TE record route                                     | RFC 3209, section 4.4                            | tunnel `record_route`                                             |

### VPNs, VPLS, and EVPN

| Feature                                                        | Standard                                                                                 | In model                                                                  |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| L3VPN: route distinguishers, route targets                     | RFC 4364; route targets: RFC 4360, RFC 5668 (4-byte AS)                                  | VRF `route_distinguisher`, `route_targets`                                |
| Which VPN routes a VRF takes and sends                         | RFC 4364, sections 4.3.1 and 4.3.2                                                       | VRF `import_policy`, `export_policy`                                      |
| VPN routes over BGP                                            | RFC 4364 (`vpnv4`), RFC 4659 (`vpnv6`)                                                   | neighbor `address_families`                                               |
| Ethernet pseudowires, set up by LDP                            | RFC 4448 (raw mode), RFC 8077 (the PWid FEC)                                             | `interfaces.pseudowire`                                                   |
| A pseudowire's MTU and control word                            | RFC 8077, section 6.4 (interface MTU), RFC 4385 and RFC 4448, section 4.6 (control word) | pseudowire `mtu`, `control_word`                                          |
| A pseudowire that carries tagged VLANs, or a QinQ VLAN         | RFC 4448, sections 4.1 and 4.4.1 (tagged mode, PW type 4, and raw mode)                  | pseudowire `trunk_vlans`, `qinq_vlan`                                     |
| VPLS with LDP                                                  | RFC 4762                                                                                 | several `interfaces.pseudowire` in one VLAN                               |
| VPLS: BGP finds the PEs and sets up the pseudowires            | RFC 4761                                                                                 | VLAN `vpls` with `site_id`, neighbor `address_families` with `l2vpn-vpls` |
| VPLS: BGP finds the PEs, LDP sets up the pseudowires           | RFC 6074; RFC 4762, section 6.1.1; RFC 8077, section 6.2                                 | VLAN `vpls` with `vpls_id`                                                |
| EVPN over VXLAN: VTEPs (type 3 routes), MAC addresses (type 2) | RFC 7432, RFC 8365 (VXLAN, ingress replication)                                          | `interfaces.vxlan` with `evpn` and `access_vlan`                          |
| EVPN routes over BGP                                           | RFC 7432, section 7 (AFI 25, SAFI 70: `l2vpn-evpn`)                                      | neighbor `address_families`                                               |

### BFD and VRRP

| Feature                                                  | Standard                              | In model                                                     |
| -------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------ |
| BFD, single hop, for BGP, OSPF, IS-IS, and static routes | RFC 5880, RFC 5881, RFC 5882          | `bfd` on neighbors, interfaces, static routes; `routing.bfd` |
| BFD multihop                                             | RFC 5883                              | `bfd` with `multihop`                                        |
| VRRP                                                     | RFC 9568 (VRRPv3, obsoletes RFC 5798) | interface `vrrp`                                             |

IPv4 VRRP groups run the platform's default version, which is VRRPv2 on Junos, VRP, and FortiOS.

## Addresses

| Feature                           | Standard                                              | In model                                                  |
| --------------------------------- | ----------------------------------------------------- | --------------------------------------------------------- |
| Special-purpose (bogon) addresses | BCP 153 (RFC 6890, RFC 8190)                          | `presets.bogons`                                          |
| Private IPv4                      | BCP 5 (RFC 1918)                                      | `presets.rfc1918`                                         |
| Shared address space (CGNAT)      | BCP 153 (RFC 6598)                                    | `presets.bogons.ipv4.shared_address_space`                |
| IPv4 prefixes (CIDR)              | BCP 122 (RFC 4632)                                    | every prefix; `address` helpers; `presets.default_routes` |
| IPv6 addressing                   | RFC 4291                                              | every IPv6 address; `address` helpers                     |
| How IPv6 is written               | RFC 5952                                              | `address.host`, `.first`, `.last`                         |
| IPv6 router advertisements        | RFC 4861; RFC 8106 for DNS servers and search domains | interface `ipv6_ra`                                       |
| Proxy ARP                         | Practice: RFC 1027                                    | VLAN interface `proxy_arp`                                |

## Switching

<!-- vale Google.Units = NO -->

| Feature                              | Standard                                                     | In model                                                       |
| ------------------------------------ | ------------------------------------------------------------ | -------------------------------------------------------------- |
| VLANs: access, trunk, native         | IEEE 802.1Q-2022                                             | `switching.vlans`, `access_vlan`, `trunk_vlans`, `native_vlan` |
| Link aggregation, LACP               | IEEE 802.1AX-2020                                            | `interfaces.lag`, `mode`                                       |
| STP, RSTP, MSTP                      | IEEE 802.1Q-2022, which now holds 802.1D, 802.1w, and 802.1s | `switching.stp`, port `stp`                                    |
| LLDP                                 | IEEE 802.1AB-2016                                            | `switching.lldp`, port `lldp`                                  |
| Forward error correction (FEC)       | IEEE 802.3, Clause 91 (RS-FEC) and Clause 74 (BASE-R FEC)    | port `fec`                                                     |
| Ethertypes (IPv4, IPv6, ARP)         | IEEE EtherType registry                                      | port `ethertypes`                                              |
| BPDU guard, root guard               | Not a standard: each vendor's own                            | port `stp.bpdu_guard`, `stp.guard`                             |
| DHCP snooping                        | Not a standard: each vendor's own                            | `switching.dhcp_snooping`, port `dhcp_trusted`                 |
| Dynamic ARP inspection               | Not a standard: each vendor's own                            | `switching.arp_inspection`, port `dhcp_trusted`                |
| RA guard                             | RFC 6105                                                     | `switching.ra_guard`, port `ra_trusted`                        |
| Private VLANs                        | RFC 5517                                                     | `switching.vlans` `private_vlan`                               |
| QinQ, a second tag                   | IEEE 802.1ad, now in IEEE 802.1Q-2022                        | port `qinq_vlan`                                               |
| Service tag, TPID 0x88a8             | IEEE 802.1ad, now in IEEE 802.1Q-2022                        | port `tpid`                                                    |
| A VLAN interface inside another VLAN | IEEE 802.1ad's stacked tags                                  | VLAN interface `inner_vlan_id`                                 |
| VLAN translation                     | IEEE 802.1Q-2022, VID translation table                      | port `vlan_translation`                                        |
| Rate limit and burst                 | Practice: RFC 2697 (Informational)                           | `rate_limit` on an interface, ACL rule `rate`                  |
| Rate limit for each prefix           | Not a standard: each vendor's own, such as RouterOS's PCQ    | `rate_limit.per_prefix`                                        |
| Rate limit with two rates            | Practice: RFC 2698 (Informational), color-blind              | `rate_limit` `pir`, `be`, `exceed`                             |

<!-- vale Google.Units = YES -->

The model only picks MSTP as a mode. It has no MSTP regions or instances.

## Tunnels and services

### Tunnels

| Feature   | Standard                                        | In model               |
| --------- | ----------------------------------------------- | ---------------------- |
| GRE       | RFC 2784                                        | `interfaces.gre`       |
| VXLAN     | Practice: RFC 7348 (Informational)              | `interfaces.vxlan`     |
| WireGuard | Not a standard: the WireGuard paper (NDSS 2017) | `interfaces.wireguard` |

### IPsec

| Feature                                                   | Standard                                                                      | In model                              |
| --------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------- |
| IPsec, route-based                                        | RFC 4301, ESP (RFC 4303), IKEv2 (RFC 7296)                                    | `interfaces.ipsec`                    |
| IPsec, policy-based                                       | RFC 4301 §4.4.1, RFC 7296 §2.9                                                | `firewall.ipsec`, `traffic_selectors` |
| IPsec algorithms                                          | RFC 8221 (ESP), RFC 8247 (IKEv2)                                              | `ike`, `esp`, `presets.ipsec_rfc8247` |
| IPsec liveness checks                                     | RFC 7296 §2.4                                                                 | `liveness_check`                      |
| IPsec NAT traversal                                       | RFC 7296 §2.23, RFC 3948 (ESP in UDP, NAT-keepalive)                          | `nat_traversal`, `nat_keepalive`      |
| IPsec with certificates                                   | RFC 7296 §2.15 and §3.6, RFC 5280 (X.509)                                     | `certificate`, `ca_certificate`       |
| IPsec, the peer's identity                                | RFC 7296 §3.5; matched to the certificate: RFC 4945 §3.1; written as RFC 4514 | `remote_identity`                     |
| IPsec, the tunnel in a VRF                                | Practice: OpenConfig network instance; VRF: RFC 4364                          | `vrf` of `interfaces.ipsec`           |
| IPsec remote access                                       | RFC 7296 §1.1.3 and §2.19                                                     | `services.ipsec_remote_access`        |
| Its address and DNS servers                               | RFC 7296 §3.15 (configuration payload)                                        | `services.ipsec_remote_access`        |
| Its narrowed traffic selectors                            | RFC 7296 §2.9                                                                 | `services.ipsec_remote_access`        |
| Its users: by certificate, or by EAP, which RADIUS checks | RFC 7296 §2.16, RFC 3579 (Informational)                                      | `services.ipsec_remote_access`        |

### DHCP

| Feature                           | Standard                                                          | In model                                           |
| --------------------------------- | ----------------------------------------------------------------- | -------------------------------------------------- |
| DHCP server                       | RFC 2131                                                          | `services.dhcp_server`                             |
| DHCP server for a relay's clients | RFC 2131 §4.3.1: `giaddr`, the relay's address, picks the network | `relay` of `services.dhcp_server`                  |
| DHCPv6 server                     | RFC 9915, which obsoletes RFC 8415; RFC 3646 for DNS servers      | `services.dhcpv6_server`                           |
| DHCP relay                        | RFC 1542, RFC 2131; RFC 9915 for DHCPv6                           | `services.dhcp_relay`                              |
| Option 82 on a DHCP relay         | RFC 3046                                                          | `relay_agent_information` of `services.dhcp_relay` |

### PPPoE

| Feature                                 | Standard                                                                   | In model                                                                     |
| --------------------------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| PPPoE server                            | Practice: RFC 2516 (Informational)                                         | `services.pppoe_server`                                                      |
| PPPoE client                            | Practice: RFC 2516 (Informational); IPCP (RFC 1332) gives its IPv4 address | `interfaces.pppoe_client`                                                    |
| IPv6 prefixes delegated over PPPoE      | RFC 9915 (DHCPv6) over RFC 5072 (IPv6CP)                                   | `prefix_delegation` of `services.pppoe_server` and `interfaces.pppoe_client` |
| A /64 of that prefix for each interface | RFC 7084 (Informational)                                                   | `prefix_delegation` of `services.pppoe_server` and `interfaces.pppoe_client` |
| The prefix or length a client asks for  | RFC 9915 §18.2.1, RFC 8168                                                 | `prefix_delegation` of `services.pppoe_server` and `interfaces.pppoe_client` |
| SLAAC on a PPPoE session                | RFC 4861 and RFC 4862 over RFC 5072 (IPv6CP)                               | `slaac` of `services.pppoe_server` and `interfaces.pppoe_client`             |

### RADIUS for subscribers

| Feature                                                        | Standard                                                    | In model                                                                                                           |
| -------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Subscribers checked by RADIUS                                  | RFC 2865                                                    | `radius` of `services.dhcp_server`, `services.dhcpv6_server`, and `services.pppoe_server`                          |
| RADIUS accounting                                              | RFC 2866 (Informational); interim: RFC 2869 (Informational) | `radius` of `services.dhcp_server`, `services.dhcpv6_server`, and `services.pppoe_server`, `acct_interim_interval` |
| RADIUS disconnect and change                                   | RFC 5176 (Informational)                                    | `services.pppoe_server`                                                                                            |
| A DHCP client known by its MAC address, or the one in its DUID | Practice, not a standard                                    | `radius` of `services.dhcp_server`, `services.dhcpv6_server`                                                       |
| A DHCP client known by its line                                | RFC 3046 (circuit ID), sent as RFC 4679 (Informational)     | `radius` of `services.dhcp_server`                                                                                 |
| A delegated prefix from RADIUS                                 | RFC 4818                                                    | `services.dhcpv6_server`, `services.pppoe_server`                                                                  |
| A /64 for SLAAC from RADIUS                                    | RFC 3162 (`Framed-IPv6-Prefix`)                             | `slaac` of `services.pppoe_server`                                                                                 |

### DNS and NTP

| Feature                       | Standard                             | In model                            |
| ----------------------------- | ------------------------------------ | ----------------------------------- |
| NTP client and server         | RFC 5905                             | `system.ntp`, `services.ntp_server` |
| DNS resolvers used and served | STD 13 (RFC 1034, RFC 1035)          | `system.dns`, `services.dns_server` |
| DNS64                         | RFC 6147; the NAT64 prefix, RFC 6052 | `services.dns64`                    |

## Firewall

| Feature                                               | Standard                                                                                      | In model                                                                             |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Bad TCP flag combinations                             | STD 7 (RFC 9293) for the flags. Which to drop is practice.                                    | `tcp_flags` match, `presets.bad_tcp_flags`                                           |
| Service ports                                         | IANA port registry, BCP 165 (RFC 6335)                                                        | `presets.ports`                                                                      |
| IP protocols by name or number                        | IANA protocol numbers (RFC 5237); STD 5 (RFC 791), STD 86 (RFC 8200)                          | `protocol` match                                                                     |
| Amplification ports                                   | Practice: CISA alert TA14-017A (archived, last revised 2019)                                  | `presets.udp_amplifiers`                                                             |
| SYN cookies                                           | Practice: RFC 4987 (Informational)                                                            | `system.ip_stack.syn_cookies`                                                        |
| Malformed packets dropped before any rule             | Addresses: RFC 4291. IPv4 options: BCP 186 (RFC 7126). IPv6 options: RFC 9288 (Informational) | `firewall.malformed`                                                                 |
| Limits on what reaches the CPU                        | Practice: RFC 6192 (Informational)                                                            | `system.cpu_protection`                                                              |
| Flood limits for each address, SYN proxy              | Practice: RFC 4987 (Informational)                                                            | `firewall.flood_limits`                                                              |
| ICMP redirects on or off                              | STD 5 (RFC 792); RFC 4861 for IPv6                                                            | `system.ip_stack.icmp_redirects`                                                     |
| Source address check (uRPF)                           | BCP 84 (RFC 3704, updated by RFC 8704)                                                        | interface `urpf`                                                                     |
| Source-based blackholing                              | Practice: RFC 5635 (Informational)                                                            | a blackhole route, with `urpf`                                                       |
| CGNAT with a fixed block of ports for each subscriber | Practice: RFC 7422 (Informational); BCP 127 (RFC 6888) REQ-4 (port limit)                     | `to_pool`, `port_allocation: "deterministic"`, `port_set_size`                       |
| CGNAT that hands out blocks of ports, and logs each   | RFC 8512 `port-set-size`; BCP 127 (RFC 6888) REQ-4 (port limit) and REQ-14 (less to log)      | `to_pool`, `port_allocation: "dynamic"`, `port_set_size`, `port_sets_per_subscriber` |
| How long a subscriber keeps a block it doesn't use    | RFC 8512 `port-set-timeout`                                                                   | `port_set_timeout`                                                                   |
| NAT64                                                 | RFC 6146; RFC 6052 for the prefix and the IPv4 address in it                                  | `then: "nat64"`, with the prefix in `if.dst`                                         |

Six ports of `presets.udp_amplifiers` are not in the CISA alert: SLP, MS-SQL, ARD, CoAP, Ubiquiti, and DVR.

## Quality of service

| Feature                                           | Standard                                                             | In model                       |
| ------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------ |
| DSCP, class selectors `cs0` to `cs7`              | RFC 2474, with the names of the IANA DSCP registry                   | marking `dscp`                 |
| Marking where a network's DiffServ begins         | Practice: RFC 2475 (Informational)                                   | `qos.marking`                  |
| Assured forwarding `af11` to `af43`               | RFC 2597                                                             | marking `dscp`                 |
| Expedited forwarding `ef`, `voice-admit`          | RFC 3246, RFC 5865                                                   | marking `dscp`                 |
| Lower effort `le`, non-queue-building `nqb`       | RFC 8622, RFC 9956                                                   | marking `dscp`                 |
| Which DSCP each kind of traffic takes             | Practice: RFC 4594 (Informational)                                   | marking `dscp`, `qos.classes`  |
| Priority in a VLAN tag (PCP)                      | IEEE 802.1Q-2022                                                     | marking `pcp`, class `pcp`     |
| Trust for each port                               | Practice: RFC 2475 (Informational), section 6.1; RFC 2474, section 3 | port `qos_trust`               |
| Classes by DSCP (behavior aggregates)             | Practice: RFC 2475 (Informational)                                   | `qos.classes`, `default_class` |
| A queue sent first, capped so it starves no other | RFC 3246, section 2.10; practice: RFC 4594 (Informational)           | strict queue, `max`            |
| Bandwidth kept for each class                     | RFC 2597, section 1                                                  | weighted queue, `share`        |
| Schedulers, and the interface that takes one      | OpenConfig `openconfig-qos`                                          | `qos.schedulers`, `scheduler`  |
| A class set by a marking rule                     | OpenConfig `openconfig-qos`                                          | marking `class`                |
| A queue's depth, and tail drop                    | OpenConfig `openconfig-qos`                                          | `depth_packets`                |
| Random early detection (RED)                      | RFC 2309 (Informational), replaced by RFC 7567 (BCP 197)             | `red`                          |

A packet on a port without trust takes `default_class`, unless a marking rule gives it a class. Its DSCP stays as it was, as RFC 2474 says.

## Monitoring and management

| Feature                            | Standard                                                                           | In model                                       |
| ---------------------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------- |
| SNMPv3 with USM (SHA-1, DES)       | STD 62 (RFC 3411 to RFC 3418)                                                      | `monitoring.snmp.users`                        |
| SNMPv3 AES-128 privacy             | RFC 3826                                                                           | `privacy: "aes128"`                            |
| SNMPv3 SHA-256 authentication      | RFC 7860                                                                           | `auth: "sha256"`                               |
| SNMPv2c read community             | RFC 1901 (Historic)                                                                | `monitoring.snmp.community`                    |
| SNMP traps                         | RFC 3416 (version 2c), RFC 3414 (version 3), port 162 (RFC 3417)                   | `monitoring.snmp.traps`                        |
| Syslog severities and UDP port 514 | RFC 5424 (the eight severities), RFC 5426 (UDP)                                    | `monitoring.syslog`, `system.logging`          |
| Syslog over TLS, port 6514         | RFC 5425                                                                           | syslog `transport_security`                    |
| Flow timeouts                      | RFC 6728 (`activeTimeout`, `idleTimeout`)                                          | `flow_export` `active_timeout`, `idle_timeout` |
| ICMP probes                        | RFC 4560 (ping test); echo: RFC 792, RFC 4443                                      | `monitoring.probes`                            |
| sFlow                              | Not a standard: sFlow version 5 (sflow.org)                                        | `flow_export` `sflow`                          |
| NetFlow v9                         | Practice: RFC 3954 (Informational)                                                 | `flow_export` `netflow-v9`                     |
| IPFIX                              | STD 77 (RFC 7011)                                                                  | `flow_export` `ipfix`                          |
| SSH, user keys                     | RFC 4251 to RFC 4254 (keys: RFC 4252), RFC 4256 (`keyboard-interactive`)           | `management.ssh`, user `ssh_keys`              |
| A device's SSH host key, checked   | RFC 4251 §4.1. Practice: OpenSSH `known_hosts`, `StrictHostKeyChecking accept-new` | [How Circuit logs in](/guide/apply#host-keys)  |
| Logins through servers, accounting | TACACS+: RFC 8907 (Informational). RADIUS: RFC 2865, RFC 2866 (Informational)      | `system.aaa`                                   |
| The device's own services in a VRF | Practice: OpenConfig `network-instance` of an NTP or syslog server                 | `vrf` on a service or a server                 |
| Certificates in PEM                | RFC 5280 (X.509), RFC 7468 (PEM)                                                   | `system.certificates`                          |
| Lists of revoked certificates      | RFC 5280 §5, fetched over HTTP                                                     | `crl_url` of `system.certificates`             |
| Alarm severities                   | ITU-T X.733                                                                        | `system.alarms`                                |
| Time zones                         | IANA Time Zone Database (BCP 175, RFC 6557)                                        | `system.timezone`                              |
| Peering records                    | Not a standard: PeeringDB API                                                      | `integrations.peeringdb`, interface `exchange` |

The format of a syslog message is each platform's own.

## Field names

| Field                                                                   | Named after                                                                 |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| OSPF range `cost`, `virtual_links`, interface `network` and `neighbors` | RFC 9129                                                                    |
| IS-IS `authentication`                                                  | `openconfig-keychain`: `HMAC_SHA_1`, `key-id`                               |
| `level2_to_level1`                                                      | `openconfig-isis`: `level2-to-level1`, `import-policy`                      |
| LDP `address_families`, `targets`                                       | `openconfig-mpls-ldp`: `address-families`, `targeted`, `targets`            |
| LDP `ipv6_transport_address`, `prefer_ipv4_transport`                   | RFC 9070: `transport-address`, `prefer-ipv4`                                |
| LDP `neighbors`                                                         | OpenConfig LDP: `neighbors`                                                 |
| `rsvp_te` tunnels                                                       | `openconfig-mpls-te`: `tunnels`, `destination`, `hop-type`, `bandwidth`     |
| Tunnel `secondary_paths`                                                | `openconfig-mpls-te`: `p2p-secondary-paths`                                 |
| Tunnel `setup_priority`, `hold_priority`                                | `openconfig-mpls-rsvp`: `setup-priority`, `hold-priority`                   |
| `admin_groups`                                                          | OpenConfig: `admin-groups`                                                  |
| Tunnel `record_route`                                                   | OpenConfig: `record-route-enabled`                                          |
| OSPF area `traffic_engineering`                                         | OpenConfig OSPFv2 area: `traffic-engineering-enabled`                       |
| VRF `import_policy`, `export_policy`                                    | OpenConfig network instance: `import-policy`, `export-policy`               |
| VLAN `vpls`, family `l2vpn-vpls`                                        | OpenConfig network instance: `route-distinguisher`, `site-id`, `L2VPN_VPLS` |
| VXLAN `evpn`                                                            | OpenConfig EVPN instance: `route-distinguisher`, route targets              |
| Port `stp.bpdu_guard`, `stp.guard`                                      | `openconfig-spanning-tree`                                                  |
| Port `tpid`                                                             | `openconfig-vlan`: `tpid`, `TPID_0X8100`, `TPID_0X88A8`                     |
| `inner_vlan_id`                                                         | `openconfig-vlan`: `inner-vlan-id`                                          |
| `rate_limit`, ACL rule `rate`                                           | `openconfig-qos`: `cir`, `bc`, `pir`, `be`, `exceed-action`                 |
| `traffic_selectors`                                                     | RFC 9061: `traffic-selector`                                                |
| `qos.schedulers`                                                        | `openconfig-qos`: scheduler, `priority` STRICT                              |
| Marking `class`                                                         | `openconfig-qos`: a classifier's `target-group`                             |
| `depth_packets`                                                         | `openconfig-qos`: `max-queue-depth-packets`, `DROP_TAIL`                    |
| `red`                                                                   | `openconfig-qos`: `red`, `min-threshold-percent`, `max-threshold-percent`   |
