---
description: What to know before you run Circuit on MikroTik RouterOS 7, feature by feature.
---

# RouterOS

MikroTik RouterOS 7, `platform: "routeros"`. Tested on a CCR2216-1G-12XS-2XQ with 7.23, an RB5009UG+S+ with 7.24, and CHR with 7.24. The [feature matrix](/reference/platforms#feature-matrix) lists what works.

## Before the first apply

- **PPPoE subscribers.** Move every subscriber from `/ppp secret` to RADIUS first. The plan removes each local secret, PPP profile, and PPPoE server that `services.pppoe_server` doesn't write. See [PPPoE server](#pppoe-server).
- **CHR.** Circuit disables every network adapter the config leaves out.
- **Version.** `diff` and `apply` stop on another major version. RouterOS 6 takes other commands, so Circuit doesn't support it.

### Model limits

`circuit validate` checks each of these.

| Model   | Limit                                                                  |
| ------- | ---------------------------------------------------------------------- |
| CCR2216 | A LAG holds at most 8 ports.                                           |
| CCR2216 | The hardware ACLs hold about 5 different port ranges.                  |
| RB5009  | It has no serial console, so `connection.console` is refused.          |
| CHR     | Its ports are the virtual machine's adapters: `virtual-1` is `ether1`. |

## Switching

### 802.1ad service tags

- Write `tpid: "0x88a8"` on every switched port and LAG, or on none. All of them are on one bridge, which has one TPID.
- A frame with an 802.1Q tag then counts as untagged on each port. An access port takes it into its VLAN with its tag inside, as a QinQ port does.
- Circuit refuses these beside it, as none was tried on such a bridge: DHCP snooping, RA guard, `stp: false`, `ethertypes`, hardware ACLs, and pseudowires.

## Interfaces

### VLAN interface on an inner VLAN

A VLAN interface with `inner_vlan_id` sits on the outer VLAN's plain VLAN interface. When the config has none, Circuit adds one, named after the VLAN.

### Forward error correction

- Without `fec`, a CCR2216 uses none, and the link stays down if the other end uses it.
- An Arista DCS-7060CX uses RS-FEC on a 100G DAC by itself. That link needed both `speed: "100g"` and `fec: "rs"`.
- `rs` works at 25G, 50G, and 100G, and `base_r` at 25G, 40G, and 50G. `circuit validate` refuses another pair.

## Routing

### OSPF traffic engineering

Circuit doesn't turn it off: the plan stops and says why. RouterOS's routing process crashed each way this was tried.

### IS-IS on both levels

- `level2_to_level1` is refused. A router on both levels leaks every level 2 route into level 1, and its filter chain held none back.
- `circuit validate` warns about `level_capability: "level-1-2"`.
- The level 1 routers behind such a router got no default route from it.

### RSVP-TE tunnels

- **What a tunnel carries.** Only the pseudowires whose far PE is its `destination`, with those BGP sets up for a VPLS. Routes and an L3VPN's traffic keep to LDP and the IGP, and no route can point into a tunnel.
- **Beside IS-IS.** Write `explicit_path`, and no `admin_groups`. CSPF reads OSPF's traffic engineering, and IS-IS carries none.
- **Standby.** Write `standby` on the first secondary path only. RouterOS sets up one secondary path ahead, the first that comes up.
- **Back to the primary.** A tunnel on a secondary path tries its primary path again about every 30 seconds.
- **When a tunnel goes down.** It keeps its pseudowires, and their frames are lost until it is up again.
- **No protection.** RouterOS has no fast reroute, and no link or node protection.

::: details How Circuit writes it

RouterOS keeps a tunnel's priorities and record route on its paths alone, so Circuit writes them on each path of the tunnel.

:::

### EVPN

- RouterOS 7.24 runs EVPN over VXLAN only: no EVPN over MPLS, no EVPN-VPWS, and no multihoming of its own.
- Give each segment route targets of its own. RouterOS's EVPN routes carry VNI 0, so the VTEPs tell the segments apart by route targets alone.
- A neighbor that carries `l2vpn-evpn` carries nothing else.
- RouterOS announces no IP address beside a MAC address, and no IP prefix (type 5 routes).
- It announces no route for its own VLAN interfaces. The far VTEPs reach them by flooding.

## Firewall and NAT

### Address sets written elsewhere

An address set written `"external"` is a RouterOS address list. Circuit leaves its entries alone.

### NAT64 and DNS64

Refused. MikroTik's NAT page says RouterOS does not support NAT64, and its DNS server has no DNS64. A CHR with 7.24.6 has no setting for either.

## IPsec

### Route-based tunnels

Refused: write a policy-based tunnel in `firewall.ipsec`.

::: details Why

- RouterOS 7.24 has no XFRM interface.
- RouterOS 7.25.2, the newest stable release when tested, has one. After an export of `/ip ipsec`, a policy bound to it took every packet, the router's management too. Circuit's read exports the router before each plan.
- A second XFRM interface's policy did the same with no export.

:::

### Policy-based tunnels

- It can't run beside a `fast_path` rule, whose flows skip IPsec's policies.
- The tunnel's `local_address` must be outside every VRF, as RouterOS runs IKE in the main table only.
- `ca_certificate` must be the router's only certificate without a private key. RouterOS takes a peer's certificate that any certificate it holds signed.

A policy-based tunnel can't take these yet:

| Refused                                             | Why                                                                 |
| --------------------------------------------------- | ------------------------------------------------------------------- |
| AES-GCM in IKE                                      | The IKE daemon has none.                                            |
| `nat_traversal: "always"`, ESP in UDP without a NAT | RouterOS has no setting for it.                                     |
| `nat_keepalive`                                     | RouterOS has no setting for it.                                     |
| A `liveness_check` with an interval                 | RouterOS asks a silent peer again every 5 seconds, whatever is set. |
| `remote_identity`                                   | RouterOS doesn't check it reliably, as below.                       |

RouterOS matches a peer by the ID the peer sends, never by its certificate's subject, and only when the peer starts IKE. When RouterOS starts it, it takes the peer whatever identity it expects.

### Remote access

- Write one remote access on a router, with one traffic selector. RouterOS narrows a client that asks for all its traffic to the first selector alone.
- It can't run beside a `fast_path` rule, whose flows skip IPsec's policies.
- As for a policy-based tunnel, IKE has no AES-GCM and runs in the main table only. `ca_certificate` must be the router's only certificate without a private key.
- Its RADIUS servers for EAP may be in a VRF.
- RouterOS also gives a client the selectors as the subnets of its configuration payload.

::: warning About 1 login in 256 fails

On RouterOS 7.24.6, IKE on UDP 4500 fails for a client whose own IKE SPI starts with a zero byte: the router answers nothing. Each login picks a new SPI, so a new try fails again only by the same chance.

:::

## Quality of service

### What skips it

Traffic on the fast path or offloaded to the switch chip skips marking and queues.

| With                      | Marking                                                                                                         | Scheduler                                               |
| ------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| A `fast_path` rule        | Refused                                                                                                         | Refused                                                 |
| `system.hardware_offload` | Only for a rule whose `in_interface` or `out_interface` matches a VLAN interface with `hardware_offload: false` | Only on a VLAN interface with `hardware_offload: false` |

### Trust

- `qos_trust` is refused on a switched port. A routed packet arrives through a VLAN interface, not the bridge port.
- A packet the router sends itself is sorted by its DSCP and PCP.
- Some CRS3xx, CRS5xx, CCR2116, and CCR2216 models have trust settings in their switch chip from 7.15. Circuit doesn't build them: a CHR has no switch chip to prove them.

::: details How Circuit writes it

- The mangle table's forward chain gives each routed packet a packet mark before the marking rules, by what its in-interface trusts: `qos-trust-dscp`, `qos-trust-pcp`, or `qos-trust-dscp-pcp`.
- A packet from any other interface takes `qos-trust-none`. A marking rule's class replaces the mark.
- Each scheduler's postrouting chain sends `qos-trust-none` to the default class's queue. It looks at the DSCP or the PCP only where the mark allows.

:::

### Schedulers

- Write the scheduler's `rate`, and the `max` of each strict queue.
- A scheduler is refused on a switched port, whose routed packets leave through the VLAN interface.
- A strict queue keeps its `max` and goes first. A weighted queue keeps its share of the rate less the strict queues' `max`.
- What a weighted queue leaves unused goes to the other weighted queues alike, not by share.
- An interface without `scheduler` sends one queue, first in first out.

::: details How Circuit writes it

- RouterOS queues with HTB. It gives each queue the rate it keeps first, then lends what is left by priority.
- A priority for each weighted queue would give all that is left to one. A cap at each share would leave the link idle when the other queues are.
- A marking rule's `class` is a packet mark of the class's name. Each scheduler moves it into its queue before it looks at the DSCP.
- A class's `pcp` is RouterOS's ingress priority, the PCP of the VLAN tag a packet arrived with. The scheduler looks at it after the DSCP.

:::

### Queue depth and RED

- RouterOS's RED counts bytes, so Circuit counts a packet as 1500 bytes. A queue of full-size packets holds `depth_packets`, and one of smaller packets holds more of them.
- The thresholds of RED are rounded down to whole packets. RouterOS refuses two that come to the same number.
- RouterOS has no setting for how often RED drops between its thresholds.

::: details How Circuit writes it

A queue with `depth_packets` takes a queue type of its own: a FIFO of that many packets, or RED.

:::

### Policing with two rates

RouterOS has none (RFC 2698). A queue's `limit-at` and `max-limit` shape with HTB, holding what comes above them. The firewall's `limit` matcher polices one rate.

## Services

### PPPoE server

- Subscribers live in RADIUS, not in `/ppp secret`.
- The plan sets the profiles `default` and `default-encryption` back to RouterOS's defaults.
- A prefix RADIUS sends (`Delegated-IPv6-Prefix`) needs no setting. The session delegates it, with or without `prefix_delegation`.

### DHCP servers with RADIUS

Set up the RADIUS server to let a client in by its MAC address alone. RouterOS sends an empty password, and this `User-Name`:

| Server | `User-Name`                                       | Example             |
| ------ | ------------------------------------------------- | ------------------- |
| DHCP   | The client's MAC address, in capitals             | `52:54:00:00:0B:02` |
| DHCPv6 | The MAC address in the client's DUID, in capitals | `52:54:00:00:0B:01` |

- All the DHCP and DHCPv6 servers with `radius` share one list of RADIUS servers and one `acct_interim_interval`.
- A lease lasts the `Session-Timeout` of the server's accept, when it has one.
- A DHCPv6 server asks about delegated prefixes only, and gives no address while it asks. So `radius` beside `pool` is refused there.
- A prefix the accept sends (`Delegated-IPv6-Prefix`) replaces one from `prefix_delegation`.
- RouterOS answers a change of authorization or a disconnect for a lease with a NAK.

### Option 82

Option 82 (RFC 3046) on a DHCP relay is proven on RouterOS.

- RADIUS may accept a home by its line. When a relay added Option 82 to a request, RADIUS gets its circuit ID and remote ID, as RFC 4679's `Agent-Circuit-Id` and `Agent-Remote-Id`.
- A RouterOS relay with `relay_agent_information` puts the 6 bytes of its interface's MAC address in the circuit ID. FreeRADIUS prints it as `0x525400000a03`.
- The remote ID holds the client's MAC address.

## Users and management

### Roles

RouterOS gets a group for each role, `circuit-read-only` and `circuit-operator`, proven on a CHR.

### Revoked certificates

- Once one CA has a `crl_url`, write one on each CA of the device. RouterOS checks certificates against the lists for the whole router.
- RouterOS refuses a certificate that points to the list of its CA while it holds no list of that CA.
- RouterOS has no OCSP (RFC 6960).

## Monitoring

### Syslog over TLS

Not built. RouterOS 7.24 sends syslog over TLS and checks the collector's CA. But it sends each message without the length RFC 5425 puts before it, or even a line feed after it. A collector can't tell where one message ends.
