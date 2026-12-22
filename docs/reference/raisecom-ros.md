---
description: What to know before you run Circuit on a Raisecom ROS switch, and how each feature is built, limited, and tested there.
---

# Raisecom ROS

Raisecom ROS 6.5, tested on a RAX721-C-6C48 with ROS 6.5.2. Write `platform: "raisecom-ros"`. The [feature matrix](/reference/platforms#feature-matrix) lists every feature.

## Before the first apply

- **Check the version yourself.** Circuit doesn't check it on Raisecom ROS. It writes for ROS 6.5.
- **OSPF in a VRF is refused.** A RAX721 restarted minutes after a plan removed one, with no cause in its log.
- **NETCONF stays on.** The switch answers it on port 830 whatever is set, and ROS 6.5.2 has no line that turns it off.
- **The switch answers time queries** whenever it takes time from `system.ntp`, and nothing stops it. See [NTP server](#ntp-server).
- **BPDU guard and ARP inspection hold for the whole switch**, not for one port. See [Switching](#switching).

Experimental features need `--experimental`, and are yours to test:

| Experimental                                                                               | What was seen                                       |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| [BPDU guard](#bpdu-guard), DHCP snooping, [ARP inspection](#arp-inspection)                | Only their syntax was tried, on a switch in service |
| [Private VLANs](#private-vlans)                                                            | Taken, but no frame crossed it                      |
| [uRPF](#urpf), [OSPF's newer settings](#ospf)                                              | Held back because of the restart above              |
| [BGP and its route policies](#bgp-and-route-policies), [IS-IS's leak into level 1](#is-is) | Taken, but no session came up and no route passed   |
| [Classes and trust](#quality-of-service)                                                   | Taken on spare ports, but no packet was sorted      |
| [DHCP server and relay](#dhcp-server-and-relay)                                            | No client has asked for an address yet              |

## Switching

### BPDU guard

- With `bpdu_guard`, write `edge` on each port that runs spanning tree.
- BPDU guard is one setting for the whole switch, and the switch finds edge ports by itself.

### Hardware ACLs

- An ACL's name takes 29 characters at most.
- A rule matches one TCP or UDP port, so write a rule for each port of a range.
- Circuit builds an IPv4 list and an IPv6 list, named after the ACL with `-v4` and `-v6`.
- Each list ends with a rule that lets the rest through.

### Ports bound to hosts

`bound_to` is refused. IP source guard is one setting for the whole switch, and drops IP on every port that is not trusted.

### Private VLANs

Experimental: the switch took them, but no frame crossed it.

### ARP inspection

Experimental: it turns on for every port at once, so a switch in service only parsed it.

## Interfaces

### uRPF

Experimental, and for IPv4 only. Circuit sends it only with `--experimental`, since the [restart of a RAX721](#before-the-first-apply).

## Routing

### OSPF

- OSPF in a VRF is refused, because of the [restart of a RAX721](#before-the-first-apply).
- Write a loopback as `{}`. It forms no adjacency and takes no OSPF setting.
- OSPF's newer settings are experimental: area types, ranges, timers, priority, NBMA links with their neighbors, and authentication.

### IS-IS

The leak of level 2 routes into level 1 is experimental: the switch took it, but no route crossed its route-map.

### BGP and route policies

- BGP carries IPv4 in the main table only.
- The name of a policy, a route-map on the switch, takes 20 characters at most. So does the name of a prefix set, a prefix list.
- `graceful_restart` is refused: ROS has only its timers.
- BGP and its route policies are experimental: the switch took them, but no session came up and no route crossed a route-map.

## Firewall and NAT

Circuit builds no firewall here, so no NAT and no NAT64. Filter with [hardware ACLs](#hardware-acls).

## IPsec

Not on this platform: the switch doesn't encrypt what it forwards.

## Quality of service

### Classes and trust

- A device takes 8 classes at most, as a port has 8 queues.
- Write `qos_trust` on ports. A VLAN interface sorts nothing, so trust there is refused: write it on the VLAN's ports.
- Experimental: a RAX721 took classes and both DSCP maps on spare ports, a switched one and routed ones, but no packet crossed them.

| Refused                      | Why                                                                                                                                   |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Classes by PCP               | A port takes no PCP map. Trust in the PCP alone is trust in nothing                                                                   |
| Classes beside a LAG         | No LAG has taken the trust settings                                                                                                   |
| Schedulers, queue depth, RED | The switch has no queue scheduler to set: a port's flow-queue profile shapes each queue alone                                         |
| Marking                      | Not built. A traffic policy on the port a packet arrives on marks what the switch switches within a VLAN too, not only what it routes |
| Policing with two rates      | `rate-limit` and a policer profile take two rates and their bursts, but neither writes a DSCP on what exceeds                         |

How the switch serves its queues by default is not known.

::: details How Circuit writes it

- `default_class` takes queue 0. The other classes take queue 1 and on, in the order `qos.classes` lists them.
- DSCP map 1 puts each DSCP into its class's queue. Each port that trusts the DSCP takes it.
- Map 2 puts every DSCP in queue 0. Every other port takes it, as a routed port refuses to trust its own priority alone.
- A packet without a DSCP, such as ARP, takes the port's priority, 0.
- A switched port trusts the PCP until told otherwise, so Circuit writes `mls qos trust dscp` there. A routed port trusts the DSCP already.
- A map in use can't change, so the plan lets the port go of it first and binds it again after.
- A policer sets a local priority alone, and only for green.

:::

## Services

### DHCP server and relay

- Write a server's `interface` as a VLAN interface.
- A server's name takes 16 characters at most, as the switch calls its pool by it.
- A server gives two DNS servers at most, and a lease in whole minutes.
- A server for a relay's clients (`relay`) is refused.
- Servers and relays are experimental: no client has asked one for an address yet.

### NTP server

With `system.ntp`, write `services.ntp_server: true`, or `validate` warns. The switch answers time queries either way.

### DNS server

Circuit builds none here, so no DNS64.

## Users and management

- SSH keys are refused: a key on the switch belongs to no user.
- NETCONF answers on port 830, and [nothing turns it off](#before-the-first-apply).
