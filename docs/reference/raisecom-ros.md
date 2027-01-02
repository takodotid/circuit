---
description: The limits of each Circuit feature on a Raisecom ROS switch, the test results, and the facts that you must know before the first apply.
---

# Raisecom ROS

Circuit configures switches with Raisecom ROS 6.5. We tested it on a RAX721-C-6C48 with ROS 6.5.2. Write `platform: "raisecom-ros"`. The [feature matrix](/reference/platforms#feature-matrix) shows all the features.

<DevicePanel platform="raisecom-ros" model="RAX721-C-6C48" />

The front of the device shows the numbers 25 to 48 at the 25G ports. The commands of the device give them the numbers 1 to 24, and Circuit uses the numbers of the commands. Thus socket 25 is `25g-1`, which is `twenty-fivegige 1/2/1`.

## Before the first apply

- **Check the version.** Circuit does not check the version on Raisecom ROS. It writes the config for ROS 6.5.
- **Circuit rejects OSPF in a VRF.** Some minutes after a plan removed OSPF from a VRF, a RAX721 restarted. Its log showed no cause.
- **You cannot disable NETCONF.** The switch always replies to NETCONF on port 830. ROS 6.5.2 has no line that disables it.
- **The switch replies to time queries** when it gets the time from `system.ntp`. You cannot stop these replies. Refer to [NTP server](#ntp-server).
- **BPDU guard and ARP inspection apply to the full switch**, not to one port. Refer to [Switching](#switching).
- **Circuit removes the factory SNMP communities.** The plan always removes `public` and `private`.
- **Each user is an `admin`.** Circuit rejects the other roles and `system.aaa`.

An experimental feature needs `--experimental`. Before you use an experimental feature, test it.

| Experimental                                                                                    | Result of the tests                                                                       |
| ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| [BPDU guard](#bpdu-guard), DHCP snooping, [ARP inspection](#arp-inspection)                     | Only the syntax was tested, on a switch in service.                                       |
| [Private VLANs](#private-vlans)                                                                 | The switch accepted them, but no frame went through it.                                   |
| [uRPF](#urpf), [newer OSPF settings](#ospf)                                                     | They need `--experimental` because of the [restart of a RAX721](#before-the-first-apply). |
| [BGP and its route policies](#bgp-and-route-policies), [the leak of IS-IS into level 1](#is-is) | The switch accepted them, but no session came up and no route went through a policy.      |
| [Classes and trust](#quality-of-service)                                                        | Ports that were not in service accepted them, but the switch sorted no packet.            |
| [DHCP server and relay](#dhcp-server-and-relay)                                                 | No client tried to get an address.                                                        |

## Switching

### BPDU guard

- BPDU guard is one setting for the full switch, and the switch automatically finds the edge ports.
- If you use `bpdu_guard`, write `edge: true` or `edge: false` on each port that runs spanning tree.
- If a port has `edge: true`, also write `bpdu_guard` on it.
- Circuit rejects BPDU guard together with a LAG that switches.

### LAGs

A LAG only switches. Circuit rejects addresses, a VRF, and uRPF on a LAG. It also rejects `mtu`, `stp`, `storm_control`, `mac_limit`, `ethertypes`, and QinQ there.

### Storm control and limits

- `storm_control` accepts `pps` from 1 to 262143, not `percent`. Circuit rejects `multicast`.
- `mac_limit` is from 1 to 1024.
- A rate limit is an integer in kbit/s. It must not be above the speed of the port.
- A burst is an integer in kB of 1000 bytes, from 1000 to 4096000 bytes.

### Hardware ACLs

- The name of an ACL has a maximum of 29 characters.
- A rule matches one TCP or UDP port. For a range of ports, write a rule for each port.
- Circuit builds an IPv4 list and an IPv6 list. Their names are the name of the ACL with `-v4` and `-v6`.
- Each list ends with a rule that accepts all other packets. If a rule before it matches all packets, Circuit does not write this last rule.
- Circuit rejects `description`, `rate`, and `if.vlan` in a rule.

### Ports bound to hosts

Circuit rejects `bound_to`. IP source guard is one setting for the full switch, and it discards IP packets on each port that is not trusted.

### Private VLANs

Private VLANs are experimental. The switch accepted them, but no frame went through it.

### ARP inspection

ARP inspection is experimental. It starts on all ports at the same time. Thus a switch in service only parsed the lines.

## Interfaces

### Addresses

- A routed port, a VLAN interface, and a loopback can have only IPv4 addresses.
- Circuit rejects `speed` and `mtu` on a port, and `description` and `mtu` on a VLAN interface.

### uRPF

uRPF is experimental, and it is only for IPv4. Because of the [restart of a RAX721](#before-the-first-apply), Circuit sends uRPF only with `--experimental`.

## Routing

### Static routes

A static route is only for IPv4, with a `next_hop` or `blackhole`. Circuit rejects `description` and `distance`.

### OSPF

- Circuit rejects OSPF in a VRF, because of the [restart of a RAX721](#before-the-first-apply).
- Write a loopback as `{}`. A loopback makes no adjacency and accepts no OSPF setting.
- The newer OSPF settings are experimental. They are area types, ranges, timers, priority, authentication, and NBMA (non-broadcast multi-access) links with their neighbors.
- Authentication is only with MD5.

### IS-IS

- IS-IS runs only for IPv4. It signs with HMAC-MD5 and uses one key for the two levels.
- The leak of level 2 routes into level 1 is experimental. The switch accepted the leak, but no route went through its route-map.

### BGP and route policies

- BGP is only for IPv4, and only in the main routing table.
- On the switch, a policy is a route-map, and a prefix set is a prefix list. Each name has a maximum of 20 characters.
- If you write `hold_time` or `keepalive`, write the two of them.
- Circuit rejects `graceful_restart`, because ROS has only the timers of graceful restart. It also rejects `max_prefixes`, `ttl_security`, `passive`, and `role`.
- BGP and its route policies are experimental. The switch accepted them, but no session came up, and no route went through a route-map.

## Firewall and NAT

Circuit builds no firewall here. Thus there is no NAT and no NAT64. To filter packets, use [hardware ACLs](#hardware-acls).

## IPsec

Circuit rejects IPsec here, because the switch does not encrypt the traffic that it forwards.

## Quality of service

### Classes and trust

- A device has a maximum of 8 classes, because a port has 8 queues.
- Write `qos_trust` on ports. A VLAN interface sorts no packets, thus Circuit rejects trust there. Write `qos_trust` on the ports of the VLAN.
- Classes and trust are experimental. On a RAX721, ports that were not in service accepted classes and the two DSCP maps. They were a switched port and routed ports. However, no packet went through them.

| Rejected                                              | Cause                                                                                                                                              |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Classes by PCP (the priority in a VLAN tag)           | A port accepts no PCP map. Trust in only the PCP has no effect.                                                                                    |
| Classes together with a LAG                           | The trust settings were not tested on a LAG.                                                                                                       |
| Schedulers, queue depth, RED (random early detection) | The switch has no queue scheduler that you can set. The flow-queue profile of a port shapes each queue independently.                              |
| Marking                                               | Circuit does not build it. A traffic policy on the input port marks the packets that the switch routes, and also those that it switches in a VLAN. |
| Policing with two rates                               | `rate-limit` and a policer profile accept two rates and their bursts. However, they do not write a DSCP on the packets above the rates.            |

The sequence in which the switch sends its queues by default is not known.

::: details How Circuit writes it

- `default_class` uses queue 0. The other classes use queue 1 and higher, in the sequence of `qos.classes`.
- DSCP map 1 puts each DSCP into the queue of its class. Each port that trusts the DSCP uses this map.
- Map 2 puts all DSCPs in queue 0. All other ports use this map, because a routed port cannot trust only its port priority.
- A packet without a DSCP, such as an ARP packet, gets the priority of the port, which is 0.
- By default, a switched port trusts the PCP. Thus Circuit writes `mls qos trust dscp` there. A routed port trusts the DSCP by default.
- You cannot change a map while a port uses it. Thus the plan first removes the map from the port. After the change, the plan binds the map again.
- A policer sets only a local priority, and only for green packets.

:::

## Services

### DHCP server and relay

- The `interface` of a server must be a VLAN interface.
- The name of a server has a maximum of 16 characters, because it is the name of the pool on the switch.
- A server gives a maximum of two DNS servers. Its lease is an integer in minutes, from 30 to 10080.
- Circuit rejects `relay` in a server. A server with `relay` gives addresses to the clients of a relay.
- Circuit rejects a server or a relay in a VRF.
- Servers and relays are experimental. No client tried to get an address from one.

### NTP server

If you use `system.ntp`, write `services.ntp_server: true`. If you do not write it, `validate` shows a warning. The switch replies to time queries with or without this line.

### DNS server

Circuit builds no DNS server here. Thus there is no DNS64.

## Users and management

- Circuit rejects SSH keys, because a key on the switch has no user.
- The switch has no web interface and no certificate store, and it exports no flows.
- NETCONF replies on port 830, and [you cannot disable it](#before-the-first-apply).
