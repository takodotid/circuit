---
description: Whole projects to copy from, tested on every change to Circuit.
---

# Example projects

Copy the project closest to your network from [`examples/`](https://github.com/takodotid/circuit/tree/main/examples), and change it to yours. Each one passes `circuit validate` on every change to Circuit.

| Project                                                                         | Your network                                                    | Devices | Platforms                               |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------- | ------- | --------------------------------------- |
| [A single site](#a-single-site)                                                 | A home, an office, or an internal network, without BGP          | 2       | RouterOS, VRP                           |
| [An edge router](#an-edge-router)                                               | An internet provider with its own AS number, and homes to serve | 5       | RouterOS, Junos                         |
| [A backbone in two regions](#a-backbone-in-two-regions)                         | An AS that spans regions, with branch offices                   | 2       | Junos, FortiOS                          |
| [An MPLS core](#an-mpls-core)                                                   | A provider that sells private networks between cities           | 3       | RouterOS                                |
| [A metro ring with traffic engineering](#a-metro-ring-with-traffic-engineering) | A provider that promises bandwidth across a city                | 3       | RouterOS                                |
| [A campus on OSPF](#a-campus-on-ospf)                                           | Many buildings on one private network                           | 5       | RouterOS, VRP                           |
| [A data center on IS-IS](#a-data-center-on-is-is)                               | Racks behind spine and leaf switches                            | 2       | VRP                                     |
| [Colocation with tenants](#colocation-with-tenants)                             | Customers who each get their own VLANs, addresses, and ports    | 6       | RouterOS, VRP, Junos, EOS, Raisecom ROS |
| [An internet exchange](#an-internet-exchange)                                   | A peering LAN with a file for each member                       | 2       | VRP                                     |

## A single site

A router and a switch share three VLANs. The router gives out addresses and filters what goes between them.

<ProjectMap example="single-site" />

| To see                                | Open        |
| ------------------------------------- | ----------- |
| What both devices share, in one place | `site.ts`   |
| DHCP, NAT, and a firewall             | `router.ts` |
| Access ports and a trunk              | `switch.ts` |
| A check of your own                   | `checks.ts` |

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

Two edge routers join your AS to the internet. Behind the first, a broadband gateway serves homes, an apartment block, and an office.

<ProjectMap example="edge-router" />

| To see                                              | Open                     |
| --------------------------------------------------- | ------------------------ |
| Transit, peering, BGP communities, and CGNAT        | `edge-01.ts`             |
| A customer who takes only a default route, and uRPF | `edge-02.ts`             |
| PPPoE, IPoE, and RADIUS for homes                   | `bng-01.ts`              |
| DHCP relay with Option 82, and a rate for each home | `acc-01.ts`              |
| A PPPoE client that asks for an IPv6 prefix         | `cpe-01.ts`              |
| IPsec remote access by EAP or certificate           | `bng-01.ts`, `acc-01.ts` |

:::: details The files

::: code-group

<<< @/../examples/edge-router/circuit.ts

<<< @/../examples/edge-router/sites/pop-1/edge-01.ts

<<< @/../examples/edge-router/sites/pop-2/edge-02.ts

<<< @/../examples/edge-router/sites/pop-1/bng-01.ts

<<< @/../examples/edge-router/sites/pop-3/acc-01.ts

<<< @/../examples/edge-router/sites/office-1/cpe-01.ts

:::

::::

## A backbone in two regions

Each region is a member AS of one BGP confederation, and has its own core router and transit. Outside networks see only your AS.

<ProjectMap example="backbone" />

| To see                                              | Open                       |
| --------------------------------------------------- | -------------------------- |
| A confederation, and IS-IS for the loopbacks        | `core-01.ts`, `core-02.ts` |
| IPsec tunnels to branch offices                     | `core-02.ts`               |
| CGNAT that gives out blocks of ports, and logs each | `core-02.ts`               |
| Out-of-band access in a VRF of its own              | `core-02.ts`               |

:::: details The files

::: code-group

<<< @/../examples/backbone/circuit.ts

<<< @/../examples/backbone/sites/north/core-01.ts

<<< @/../examples/backbone/sites/south/core-02.ts

:::

::::

## An MPLS core

Three provider edge routers in a row carry customers' private networks between cities. The map shows three of the customers.

<ProjectMap example="mpls-core" />

| To see                                                   | Open                   |
| -------------------------------------------------------- | ---------------------- |
| A routed VPN for a bank (L3VPN)                          | `pe-01.ts`, `pe-02.ts` |
| Pseudowires for a clinic and an internet provider (VPWS) | `pe-01.ts`, `pe-02.ts` |
| A pseudowire for a TV station's two VLANs                | `pe-02.ts`, `pe-03.ts` |
| A shared segment for a museum, with BGP (VPLS)           | `pe-01.ts`, `pe-02.ts` |
| A shared segment for a library, with BGP and LDP (VPLS)  | `pe-01.ts`, `pe-03.ts` |
| A shared segment for a school, over VXLAN (EVPN)         | `pe-02.ts`, `pe-03.ts` |

:::: details The files

::: code-group

<<< @/../examples/mpls-core/circuit.ts

<<< @/../examples/mpls-core/sites/pop-1/pe-01.ts

<<< @/../examples/mpls-core/sites/pop-2/pe-02.ts

<<< @/../examples/mpls-core/sites/pop-3/pe-03.ts

:::

::::

## A metro ring with traffic engineering

Three routers form a ring around a city. RSVP-TE tunnels reserve bandwidth for a TV station and a hospital, and choose which links they cross.

<ProjectMap example="metro-ring" />

| To see                                                     | Open                       |
| ---------------------------------------------------------- | -------------------------- |
| A tunnel whose path the router computes, with a spare path | `ring-01.ts`               |
| A tunnel on a path you write out                           | `ring-03.ts`               |
| Tunnels that keep to the short fiber                       | `ring-01.ts`, `ring-02.ts` |
| Bandwidth and admin groups on each link                    | `ring-01.ts`               |

:::: details The files

::: code-group

<<< @/../examples/metro-ring/circuit.ts

<<< @/../examples/metro-ring/sites/north/ring-01.ts

<<< @/../examples/metro-ring/sites/east/ring-02.ts

<<< @/../examples/metro-ring/sites/south/ring-03.ts

:::

::::

## A campus on OSPF

Five routers join the buildings of a campus, without BGP. Each building shows another kind of OSPF area or link.

<ProjectMap example="campus" />

| To see                                        | Open                           |
| --------------------------------------------- | ------------------------------ |
| The designated router, with BFD               | `core-01.ts`                   |
| A totally stubby area, announced as one range | `library-01.ts`                |
| A rate for each guest on the Wi-Fi            | `library-01.ts`                |
| Point-to-multipoint and NBMA links            | `field-01.ts`                  |
| IPsec tunnels by key or certificate           | `field-01.ts`                  |
| A virtual link across an area                 | `museum-01.ts`, `museum-02.ts` |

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

One hall of a data center, with a spine switch and a leaf switch that route IPv4 and IPv6 between them.

<ProjectMap example="data-center" />

| To see                                               | Open          |
| ---------------------------------------------------- | ------------- |
| Both IS-IS levels, a key for each, and route leaking | `spine-11.ts` |
| A leaf on level 1 only, and the servers' gateway     | `leaf-11.ts`  |
| Routed ports on a CloudEngine, with `reserved_vlans` | `leaf-11.ts`  |

:::: details The files

::: code-group

<<< @/../examples/data-center/circuit.ts

<<< @/../examples/data-center/sites/hall-1/spine-11.ts

<<< @/../examples/data-center/sites/hall-1/leaf-11.ts

:::

::::

## Colocation with tenants

A router, five switches, and one file for each tenant. Devices take in what a tenant needs with `include`. See [Parts and merge](/guide/parts).

<ProjectMap example="colocation" />

| To see                                          | Open          |
| ----------------------------------------------- | ------------- |
| All of a tenant in one file                     | `terramix.ts` |
| VRFs for management, services, and tenants      | `edge-01.ts`  |
| Small tenants kept apart in a private VLAN      | `tor-02.ts`   |
| A routed port for each server                   | `tor-03.ts`   |
| Ports where carriers hand off, each with a rate | `mmr-01.ts`   |
| A transit customer with its own addresses       | `hall-2.ts`   |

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

Two switches carry one peering LAN. Circuit runs the switches, and the route servers run their own software.

<ProjectMap example="internet-exchange" />

| To see                                                      | Open            |
| ----------------------------------------------------------- | --------------- |
| A member's port                                             | `cloudflare.ts` |
| The list of members                                         | `index.ts`      |
| What every member's port is                                 | `site.ts`       |
| The route servers' ports, and the link between the switches | `ix-sw-01.ts`   |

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
