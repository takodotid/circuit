---
description: Complete projects that you can copy. A test checks all of them after each change to Circuit.
---

# Example projects

The folder [`examples/`](https://github.com/takodotid/circuit/tree/main/examples) contains a complete project for each type of network in the table. Copy the project that is nearest to your network, and then change it for your network. After each change to Circuit, a test checks that all these projects pass `circuit validate`.

| Project                                                                         | Your network                                                      | Devices | Platforms                               |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------- | --------------------------------------- |
| [One site](#a-single-site)                                                      | A home, an office, or an internal network, without BGP            | 2       | RouterOS, VRP                           |
| [An edge router](#an-edge-router)                                               | An internet provider with an AS number and home customers         | 6       | RouterOS, Junos                         |
| [A backbone in two regions](#a-backbone-in-two-regions)                         | An AS in more than one region, with branch offices                | 2       | Junos, FortiOS                          |
| [An MPLS core](#an-mpls-core)                                                   | A provider with private networks between cities                   | 3       | RouterOS                                |
| [A metro ring with traffic engineering](#a-metro-ring-with-traffic-engineering) | A provider that reserves bandwidth for customers in a city        | 3       | RouterOS                                |
| [A campus on OSPF](#a-campus-on-ospf)                                           | Many buildings on one private network                             | 5       | RouterOS, VRP                           |
| [A data center on IS-IS](#a-data-center-on-is-is)                               | Racks behind spine and leaf switches                              | 2       | VRP                                     |
| [Colocation with tenants](#colocation-with-tenants)                             | A data center where each customer has VLANs, addresses, and ports | 6       | RouterOS, VRP, Junos, EOS, Raisecom ROS |
| [An internet exchange](#an-internet-exchange)                                   | A peering LAN with a file for each member                         | 2       | VRP                                     |
| [A route server](#a-route-server)                                               | A peering LAN with a route server on FRRouting                    | 1       | An adapter in the project               |

## One site {#a-single-site}

A router and a switch share three VLANs. The router gives addresses to hosts, and filters the traffic between the VLANs.

<ProjectMap example="single-site" />

| Topic                                 | File        |
| ------------------------------------- | ----------- |
| The values that the two devices share | `site.ts`   |
| DHCP, NAT, and a firewall             | `router.ts` |
| Access ports and a trunk              | `switch.ts` |
| A check for this project              | `checks.ts` |

:::: details The files

::: code-group

<<< @/../examples/single-site/circuit.ts

<<< @/../examples/single-site/sites/home/site.ts

<<< @/../examples/single-site/sites/home/router.ts

<<< @/../examples/single-site/sites/home/switch.ts

<<< @/../examples/single-site/lib/checks.ts

:::

::::

## An edge router

Two edge routers connect your AS to the internet. A broadband gateway behind the first router connects homes, a block of apartments, and an office.

<ProjectMap example="edge-router" />

| Topic                                                                                   | File                      |
| --------------------------------------------------------------------------------------- | ------------------------- |
| Transit, peering, BGP communities, and carrier-grade NAT (CGNAT)                        | `edge-01.ts`              |
| A customer that gets only a default route, and unicast reverse path forwarding (uRPF)   | `edge-02.ts`              |
| PPPoE, IPoE, and RADIUS for homes                                                       | `bng-01.ts`               |
| DHCP relay with Option 82, and a rate for each home                                     | `acc-01.ts`               |
| A PPPoE client that gets an IPv6 prefix                                                 | `cpe-01.ts`               |
| IPsec remote access with EAP or a certificate                                           | `bng-01.ts`, `acc-01.ts`  |
| TACACS+ logins, SNMPv3, and DHCPv6                                                      | `edge-02.ts`              |
| Marking                                                                                 | `edge-01.ts`              |
| A model that Circuit does not have, on a router for out-of-band access (not on the map) | `circuit.ts`, `oob-01.ts` |

:::: details The files

::: code-group

<<< @/../examples/edge-router/circuit.ts

<<< @/../examples/edge-router/sites/pop-1/edge-01.ts

<<< @/../examples/edge-router/sites/pop-2/edge-02.ts

<<< @/../examples/edge-router/sites/pop-2/oob-01.ts

<<< @/../examples/edge-router/sites/pop-1/bng-01.ts

<<< @/../examples/edge-router/sites/pop-3/acc-01.ts

<<< @/../examples/edge-router/sites/office-1/cpe-01.ts

:::

::::

## A backbone in two regions

Each region has a core router and a transit, and is a member AS of one BGP confederation. Other networks get only the number of your AS.

<ProjectMap example="backbone" />

| Topic                                               | File                       |
| --------------------------------------------------- | -------------------------- |
| A confederation, and IS-IS for the loopbacks        | `core-01.ts`, `core-02.ts` |
| IPsec tunnels to branch offices                     | `core-02.ts`               |
| CGNAT with blocks of ports, and a log of each block | `core-02.ts`               |
| Out-of-band access in an isolated VRF               | `core-02.ts`               |
| Flood limits                                        | `core-02.ts`               |

:::: details The files

::: code-group

<<< @/../examples/backbone/circuit.ts

<<< @/../examples/backbone/sites/north/core-01.ts

<<< @/../examples/backbone/sites/south/core-02.ts

:::

::::

## An MPLS core

Three provider edge (PE) routers in a row connect the private networks of customers in different cities. The map shows three of the customers.

<ProjectMap example="mpls-core" />

| Topic                                                    | File                   |
| -------------------------------------------------------- | ---------------------- |
| A routed VPN for a bank (L3VPN)                          | `pe-01.ts`, `pe-02.ts` |
| Pseudowires for a clinic and an internet provider (VPWS) | `pe-01.ts`, `pe-02.ts` |
| A pseudowire for the two VLANs of a TV station           | `pe-02.ts`, `pe-03.ts` |
| A shared segment for a museum, with BGP (VPLS)           | `pe-01.ts`, `pe-02.ts` |
| A shared segment for a library, with BGP and LDP (VPLS)  | `pe-01.ts`, `pe-03.ts` |
| A shared segment for a school, through VXLAN (EVPN)      | `pe-02.ts`, `pe-03.ts` |

:::: details The files

::: code-group

<<< @/../examples/mpls-core/circuit.ts

<<< @/../examples/mpls-core/sites/pop-1/pe-01.ts

<<< @/../examples/mpls-core/sites/pop-2/pe-02.ts

<<< @/../examples/mpls-core/sites/pop-3/pe-03.ts

:::

::::

## A metro ring with traffic engineering

Three routers make a ring around a city. RSVP-TE tunnels reserve bandwidth for a TV station and a hospital, and select the links that they use.

<ProjectMap example="metro-ring" />

| Topic                                                               | File                       |
| ------------------------------------------------------------------- | -------------------------- |
| A tunnel with a path that the router calculates, and a standby path | `ring-01.ts`               |
| A tunnel on a path that you write                                   | `ring-03.ts`               |
| Tunnels that use only the links of some admin groups                | `ring-01.ts`, `ring-02.ts` |
| Bandwidth and admin groups on each link                             | `ring-01.ts`               |

:::: details The files

::: code-group

<<< @/../examples/metro-ring/circuit.ts

<<< @/../examples/metro-ring/sites/north/ring-01.ts

<<< @/../examples/metro-ring/sites/east/ring-02.ts

<<< @/../examples/metro-ring/sites/south/ring-03.ts

:::

::::

## A campus on OSPF

Five routers connect the buildings of a campus, without BGP. Each building shows a different type of OSPF area or link.

<ProjectMap example="campus" />

| Topic                                         | File                           |
| --------------------------------------------- | ------------------------------ |
| The designated router, with BFD               | `core-01.ts`                   |
| A totally stubby area, announced as one range | `library-01.ts`                |
| A rate for each guest on the Wi-Fi            | `library-01.ts`                |
| Classes and schedulers                        | `library-01.ts`, `field-01.ts` |
| Point-to-multipoint and NBMA links            | `field-01.ts`                  |
| IPsec tunnels with a key or a certificate     | `field-01.ts`                  |
| A virtual link through an area                | `museum-01.ts`, `museum-02.ts` |

:::: details The files

::: code-group

<<< @/../examples/campus/circuit.ts

<<< @/../examples/campus/sites/data-center/core-01.ts

<<< @/../examples/campus/sites/library/library-01.ts

<<< @/../examples/campus/sites/field-station/field-01.ts

<<< @/../examples/campus/sites/museum/museum-01.ts

<<< @/../examples/campus/sites/museum/museum-02.ts

:::

::::

## A data center on IS-IS

This project is one hall of a data center. It has a spine switch and a leaf switch, which route IPv4 and IPv6 between them.

<ProjectMap example="data-center" />

| Topic                                                                             | File          |
| --------------------------------------------------------------------------------- | ------------- |
| The two IS-IS levels, a key for each level, and routes that go between the levels | `spine-11.ts` |
| A leaf on level 1 only, and the gateway of the servers                            | `leaf-11.ts`  |
| Routed ports on a CloudEngine, with `reserved_vlans`                              | `leaf-11.ts`  |

:::: details The files

::: code-group

<<< @/../examples/data-center/circuit.ts

<<< @/../examples/data-center/sites/hall-1/spine-11.ts

<<< @/../examples/data-center/sites/hall-1/leaf-11.ts

:::

::::

## Colocation with tenants

This project has a router, five switches, and one file for each tenant. Each device uses `include` to add the configuration of a tenant. Refer to [Parts and merge](/guide/parts).

<ProjectMap example="colocation" />

| Topic                                                    | File          |
| -------------------------------------------------------- | ------------- |
| All the configuration of a tenant in one file            | `terramix.ts` |
| VRFs for management, services, and tenants               | `edge-01.ts`  |
| A private VLAN that isolates the tenants from each other | `tor-02.ts`   |
| A routed port for each server                            | `tor-03.ts`   |
| Ports for carriers, one with a rate limit                | `mmr-01.ts`   |
| A transit customer that announces its address space      | `hall-2.ts`   |

:::: details The files

::: code-group

<<< @/../examples/colocation/circuit.ts

<<< @/../examples/colocation/tenants/terramix.ts

<<< @/../examples/colocation/tenants/index.ts

<<< @/../examples/colocation/sites/dc-1/site.ts

<<< @/../examples/colocation/sites/dc-1/edge-01.ts

<<< @/../examples/colocation/sites/dc-1/tor-01.ts

<<< @/../examples/colocation/sites/dc-1/tor-02.ts

<<< @/../examples/colocation/sites/dc-1/tor-03.ts

<<< @/../examples/colocation/sites/dc-1/mmr-01.ts

<<< @/../examples/colocation/sites/dc-1/hall-2.ts

:::

::::

## An internet exchange

Two switches make one peering LAN. Circuit manages the switches, but not the route servers, because these servers run different software.

<ProjectMap example="internet-exchange" />

| Topic                                                             | File            |
| ----------------------------------------------------------------- | --------------- |
| The port of a member                                              | `cloudflare.ts` |
| The list of members                                               | `index.ts`      |
| The settings of all member ports                                  | `site.ts`       |
| The ports of the route servers, and the link between the switches | `ix-sw-01.ts`   |

:::: details The files

::: code-group

<<< @/../examples/internet-exchange/circuit.ts

<<< @/../examples/internet-exchange/members/cloudflare.ts

<<< @/../examples/internet-exchange/members/index.ts

<<< @/../examples/internet-exchange/sites/ix-1/site.ts

<<< @/../examples/internet-exchange/sites/ix-1/ix-sw-01.ts

<<< @/../examples/internet-exchange/lib/checks.ts

:::

::::

## A route server

A Linux server with FRRouting sends the routes of each member to the other members. Circuit does not have an adapter for FRRouting, thus the project has its own. [Your own adapter](/guide/adapters) shows its parts.

| Topic                                       | File            |
| ------------------------------------------- | --------------- |
| The fields, the keys, and the CLI of the OS | `index.ts`      |
| The BGP sessions                            | `bgp.ts`        |
| The prefix lists and the route maps         | `policies.ts`   |
| The session and the prefixes of a member    | `cloudflare.ts` |
| The server                                  | `rs-01.ts`      |

:::: details The files

::: code-group

<<< @/../examples/route-server/circuit.ts

<<< @/../examples/route-server/adapters/frr/index.ts

<<< @/../examples/route-server/adapters/frr/bgp.ts

<<< @/../examples/route-server/adapters/frr/policies.ts

<<< @/../examples/route-server/members/cloudflare.ts

<<< @/../examples/route-server/sites/ix-1/rs-01.ts

:::

::::
