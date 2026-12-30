---
description: How Circuit builds each feature on Huawei VRP, with the limits, the rejected settings, and the experimental features.
---

# VRP

Circuit configures switches with Huawei VRP V200R005. We tested it on a CE6855-48S6Q-HI with V200R005C00SPC800. Write `platform: "vrp"`.

The [feature matrix](/reference/platforms#feature-matrix) shows all the features. This page tells you about the features that have a limit.

<DevicePanel platform="vrp" model="CE6855-48S6Q-HI" />

## Before the first apply

- **Check the version manually.** Circuit does not check the version on VRP. Make sure that the switch runs V200R005.
- **With `routing.mpls`, the switch labels all routes**, also the route of the management network. Refer to [MPLS with LDP](#mpls-with-ldp).
- **The first `read-only` or `operator` user changes command levels** for the full switch. Refer to [Roles](#roles).
- **Routed ports need `switching.reserved_vlans`.** Refer to [Routed ports](#routed-ports).
- **No user can have the name `admin`.** The switch keeps that name for its internal use.
- **Circuit configures only the CE6855-48S6Q-HI.** To use a different model, first add its port list. Refer to [Contributing](/contributing).

[Make a change](/guide/apply#not-locking-you-out) tells you how a change goes live, and which configuration comes back after a restart.

## Interfaces

### Routed ports

- Write `switching.reserved_vlans`, a range with one VLAN for each routed port. A CE6855 routes a port only on one of these VLANs.
- The range has a minimum of two VLANs, from 2 to 4063. The switch keeps VLAN 1 and VLANs 4064 to 4094 for its internal use.
- The switch keeps the range while a routed port uses it. Thus you cannot change the range in one apply while a routed port uses it. First, apply the config without the routed ports. Then apply it with the new range and the ports.

### Settings that Circuit does not build

| Rejected                                        | Cause, or alternative                                     |
| ----------------------------------------------- | --------------------------------------------------------- |
| `mtu` on a port or an interface                 | Not available in Circuit at this time                     |
| `speed` and `fec` on a port                     | Not available in Circuit at this time                     |
| `switching.lldp.interfaces`                     | Write `lldp` on the ports                                 |
| Addresses on a LAG                              | A LAG only switches. Write a VLAN interface               |
| A GRE tunnel in a VRF or between IPv6 addresses | GRE runs between IPv4 addresses in the main routing table |

### uRPF

With `loose`, the switch also discards a packet if the default route is the only route to its source.

### VLAN interfaces and bridges

| Rejected                            | Cause                                                                               |
| ----------------------------------- | ----------------------------------------------------------------------------------- |
| `inner_vlan_id` on a VLAN interface | A VLAN interface on VRP cannot terminate an inner VLAN                              |
| `interfaces.bridge`                 | A bridge domain binds one VLAN, and it cannot bind a VLAN that has a VLAN interface |

## Routing

### OSPF

- On an NBMA or point-to-multipoint link, VRP sends a hello at intervals of 30 seconds, and its dead interval is 120 seconds. On a broadcast link, these are 10 and 40 seconds. The other routers on the link need the same timers.
- Circuit rejects `neighbors` on a point-to-multipoint link, because VRP finds the neighbors by multicast.

### BGP and route policies

- Circuit rejects `bfd` on a neighbor, because it is not available in Circuit at this time.
- Write the two keys `hold_time` and `keepalive`, or write no timer. The hold time is 0, or a minimum of three times the keepalive.
- `local_address` must be on a VLAN interface, a loopback, or a routed port of the switch.
- A session has only the family of the address of the neighbor, and `l2vpn-evpn` on an IPv4 session.
- Write `then` in each rule of a policy. On V200R005, a route stops at the first rule that it matches.

### BFD

`routing.bfd` accepts an `interval` of 50 to 1000 ms and a `multiplier` of 3 to 50.

### IS-IS

- IS-IS runs on VLAN interfaces and routed ports, as one process, `isis 1`.
- On a point-to-point link, Circuit rejects a key for each level. That link sends one hello for the two levels, and VRP signs the hello with one key.

### MPLS with LDP

This feature is experimental. A CE6855 committed LDP on VLAN interfaces, but no LDP session came up.

::: warning
Before you write `routing.mpls`, make sure that the management network can have a label. With this field, all routes get a label, also the route of the management network. By default, VRP labels host routes only. Circuit makes it label all routes, as LDP does on other platforms.
:::

| Rejected                                                   | Cause                                                                                           |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| A policy for the labels that the switch accepts            | V200R005 has no such policy. A policy for the labels that the switch announces is a prefix list |
| A policy for all neighbors and a policy for some neighbors | The switch accepts only one of the two                                                          |
| MPLS with a private VLAN                                   | The Huawei guide tells you that MPLS does not run with a MUX VLAN                               |
| L3VPN                                                      | The Huawei guide tells you that a CloudEngine switch cannot be a PE                             |
| RSVP-TE, pseudowires, and VPLS                             | The CE6855 does not have them                                                                   |

### EVPN over VXLAN

This feature is experimental. A CE6855 committed it, but no remote VTEP came up.

- The maximum VNI is 16000000.
- `local_address` is the address of a VLAN interface or a loopback. A VLAN interface is up only while a port of its VLAN is up. No test on a switch used a loopback as a VTEP.
- No VLAN interface can route the VLAN of a segment.
- A session that has only `l2vpn-evpn` exchanges no IPv4 routes.

::: warning
Add or remove `l2vpn-evpn` on a neighbor only when its BGP session can stop. The switch resets that session.
:::

The route distinguisher of a segment cannot change in one apply. The switch accepts a new one only after the removal of the previous one. Remove the segment in one apply, and add it in the next apply.

::: details How Circuit writes it

- Each segment is a bridge domain with the number of its VNI. Circuit binds the domain to its VLAN, and gives it an EVPN instance.
- `interface Nve1` sends all segments from the address of the VTEP to the VTEPs that BGP finds.

:::

## Firewall and NAT

### Filtering traffic

Filter with hardware ACLs. Write them in `switching.acls`, and give the name of one in the `ingress_acl` of a port.

- The name of an ACL has a maximum of 32 characters.
- Circuit rejects `rate` in a rule, because a filter has only the actions `permit` and `deny`. It also rejects `if.vlan`.

Circuit rejects the chains of the firewall:

| Chain     | Cause                                                                               |
| --------- | ----------------------------------------------------------------------------------- |
| `input`   | V200R005 filters traffic to the switch only with a blacklist                        |
| `forward` | The traffic filter of the switch checks the switched traffic and the routed traffic |
| `output`  | The switch has no filter for the traffic that it sends                              |

### NAT

Circuit builds no NAT or NAT64 on VRP. The Huawei FAQ on NAT in CloudEngine switches tells you that only the CE12800 with a firewall card has NAT. Huawei has NAT64 on NE routers with a CGN board.

## IPsec

Circuit rejects IPsec tunnels and remote access, because the switch does not encrypt the traffic that it forwards.

## Quality of service

[Quality of service](/guide/qos) tells you about classes, trust, and schedulers. All of it is experimental on this platform. A CE6855 accepted it on a port that was not in use, but no packet went through that port.

### Rejected settings

| Rejected                                                  | Cause, or alternative                                                                       |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| More than 8 classes                                       | A port has 8 queues                                                                         |
| Classes by DSCP and by PCP together                       | A port cannot trust the DSCP and then the PCP. Use one of them                              |
| More than one strict queue                                | The switch sends the highest queue first, but strict queues in Circuit send packets in turn |
| Classes on a switch with a LAG                            | No test put the trust settings on an Eth-Trunk                                              |
| `scheduler` on a LAG or a VLAN interface                  | The switch has its queues on the ports, and a LAG is not available in Circuit at this time  |
| `qos_trust` on a VLAN interface                           | Write it on the ports of the VLAN                                                           |
| `depth_packets`, and `red`, which needs it                | V200R005 sets no depth for a queue                                                          |
| `pcp` in a marking rule                                   | `remark 8021p` changes only switched traffic                                                |
| `if.in_interface` or `if.out_interface` in a marking rule | Not available in Circuit at this time                                                       |
| A rate limit on a VLAN interface                          | Not available in Circuit at this time. Write it on a port or a LAG                          |
| A rate limit with [two rates](/guide/qos#two-rates)       | The switch cannot write a DSCP only on the traffic that is more than the rate               |

### Marking

- Marking applies to the traffic that the switch routes. The Huawei reference gives this limit for `remark dscp`.
- The switch sorts a packet by the DSCP that the packet had when it came in. Thus a rule that sets a DSCP also sets the queue of the class that lists it.

::: details How Circuit writes it

- Marking is the MQC of Huawei. Each rule has an ACL and a traffic classifier, and each family has a traffic policy. The policy applies to all the traffic that the switch receives.
- A rule that gives a `class` has a traffic behavior, which sets the queue of the class with `remark local-precedence`.

:::

### Classes and trust

- If a class other than the default lists a DSCP, the classes sort by the DSCP. If not, they sort by the PCP.
- When the classes sort by the DSCP, a packet without a DSCP, such as ARP, goes to the default class.
- If a port does not trust the field by which the classes sort, all packets go to the default class.
- All ports keep the PCP that a packet had when it came in. Without the setting that Circuit writes, the switch writes the PCP from the queue.

::: details How Circuit writes it

- `default_class` uses queue 0. The other classes use the queues from 1, in the sequence of `qos.classes`.
- If a port trusts the field by which the classes sort, it gets the DiffServ domain `circuit`. This domain puts each DSCP or PCP in the queue of its class.
- All other ports get the domain `circuit-untrusted`. It trusts the PCP, as a port does by default, and puts all PCPs in queue 0.
- A CE6855 committed the two domains on a port that was not in use with `commit trial`.

:::

### Schedulers

Without a scheduler, a port sends its highest queue first, as the switch does by default. Thus the last class in `qos.classes` goes first on that port, and `default_class` always goes last.

A `rate` and a `max` are integers in kbit/s. A `max` is from 64 kbit/s to 100 Gbit/s.

::: details How Circuit writes it

- The strict queue is PQ, with its `max` as a limit.
- The weighted queues are DRR, with their `share` as weights.
- `rate` is the `qos lr` of the port.

:::

### Two rates

A CE6855 accepts two rates and their bursts in a CAR profile, with no action for a color. The `car` of a traffic behavior accepts `yellow pass service-class <class> color yellow`, but does not accept `remark-dscp` there.

## Services

### DHCP server

This feature is experimental.

- A DHCP server is an address pool. The switch has no setting that connects the pool to its interface.
- For the clients of a relay, write a `relay` in the `network` of the server. VRP uses the pool with the network that contains the address of the relay. Thus Circuit rejects a relay that is not in that network.
- A CE6855 committed a pool for a network that none of its interfaces has, but it got no request from a relay.

### DHCPv6 server

The pool is the smallest prefix that contains its addresses. The switch skips the other addresses of the prefix, a maximum of 1024. Thus write a range that fills a prefix, or almost fills it.

The name of the server cannot contain `-`, because the switch rejects it in the name of a pool.

## Monitoring

- sFlow needs a `sampling` of 4096 or more, because the switch samples a maximum of one packet in 4096.
- An SNMP trap receiver accepts a `user`, not a `community`.

## Users and management

### Roles

`read-only` is level 1 and `operator` is level 2. When a user or `aaa.remote_role` has one of these roles, Circuit moves some commands to a different level, for the full switch:

| Commands                                                       | Level |
| -------------------------------------------------------------- | ----- |
| `display current-configuration`, `display saved-configuration` | 1     |
| `display configuration commit list`                            | 1     |
| `display logbuffer`, `display trapbuffer`                      | 1     |
| `reboot`                                                       | 2     |
| `telnet` and `stelnet`, to other hosts                         | 3     |
| `local-user change-password`, for the password of the user     | 3     |

By default, the switch keeps packet capture, SFTP, SCP, FTP, TFTP, and the users at level 3. If all users are admins, all commands keep the default level of the switch.

These points are different from the roles on other platforms:

- The two roles see the keys in the configuration, as ciphers that a person can decrypt.
- All users can change their password at login. The switch asks "Change now?" until the user changes the password that an admin set. Only a password policy for the full switch prevents these password changes, and Circuit does not set one.
- An operator cannot change the functions that the switch keeps at level 3, such as SNMP, AAA, and the user interfaces.

### SSH keys

A user can have one key, and it must be RSA.
