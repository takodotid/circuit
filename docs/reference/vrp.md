---
description: What Circuit does on Huawei VRP, what it refuses, and what is still experimental on a CE6855.
---

# VRP

VRP V200R005, tested on a CE6855-48S6Q-HI with V200R005C00SPC800. Write `platform: "vrp"`.

The [feature matrix](/reference/platforms#feature-matrix) lists every feature. This page explains the ones with a limit.

## Before the first apply

- **Check the version yourself.** Circuit doesn't check it on VRP, so make sure the switch runs V200R005.
- **MPLS labels every route**, the management network's too. See [MPLS with LDP](#mpls-with-ldp).
- **The first `read-only` or `operator` user changes command levels** for the whole switch. See [Roles](#roles).
- **Routed ports need `switching.reserved_vlans`.** See [Routed ports](#routed-ports).
- **No user can be named `admin`.** The switch keeps that name.
- **Only the CE6855-48S6Q-HI.** Another model needs its port list added. See [Contributing](/contributing).

How a change goes live, and what a restart brings back, is in [Make a change](/guide/apply#not-locking-you-out).

## Interfaces

### Routed ports

- Write `switching.reserved_vlans`, a range with one VLAN for each routed port. A CE6855 routes a port only on one of these VLANs.
- The switch keeps the range until no routed port is on it, so the range can't change under a routed port in one apply. Apply the config without the routed ports first. Then apply it with the new range and the ports.

### VLAN interfaces and bridges

| Refused                             | Why                                                            |
| ----------------------------------- | -------------------------------------------------------------- |
| `inner_vlan_id` on a VLAN interface | A VLAN interface there ends no inner VLAN                      |
| `interfaces.bridge`                 | A bridge domain binds one VLAN, and none with a VLAN interface |

## Routing

### OSPF

- On an NBMA or point-to-multipoint link, VRP says hello every 30 seconds and waits 120 for one. A broadcast link takes 10 and 40. The other routers on the link need the same timers.
- Circuit refuses `neighbors` on a point-to-multipoint link: VRP finds them by multicast.

### IS-IS

- IS-IS runs on VLAN interfaces and routed ports, as one process, `isis 1`.
- Circuit refuses a key for each level beside a point-to-point link. That link sends one hello for both levels, which VRP signs with one key.

### MPLS with LDP

Experimental: a CE6855 committed LDP on VLAN interfaces, but no LDP session came up.

::: warning
VRP labels host routes only unless told. Circuit has it label every route, as LDP does elsewhere, the management network's too.
:::

| Refused                                         | Why                                                                  |
| ----------------------------------------------- | -------------------------------------------------------------------- |
| A policy for the labels the switch takes        | V200R005 has none. A policy for the labels it gives is a prefix list |
| A policy for every neighbor beside one for some | The switch takes one or the other                                    |
| MPLS beside a private VLAN                      | Huawei's guide says MPLS doesn't run beside a MUX VLAN               |
| L3VPN                                           | Huawei's guide says a CloudEngine switch can't be a PE               |
| RSVP-TE, pseudowires, and VPLS                  | The CE6855 has none                                                  |

### EVPN over VXLAN

Experimental: a CE6855 committed it, but no far VTEP came up.

- A VNI is 16000000 at most.
- `local_address` is the address of a VLAN interface or a loopback. A VLAN interface is up only while a port of its VLAN is. No switch has tried a loopback as a VTEP.
- No VLAN interface can route a segment's VLAN.
- A session that carries `l2vpn-evpn` alone exchanges no IPv4 routes.

::: warning
The switch resets a BGP session as it starts or stops carrying EVPN routes.
:::

A segment's route distinguisher can't change in one apply, because the switch takes a new one only once the old is gone. Remove the segment in one apply, and add it in the next.

::: details How Circuit writes it

- Each segment is a bridge domain numbered by its VNI and bound to its VLAN, with its EVPN instance.
- `interface Nve1` sends every segment from the address of the VTEP to the VTEPs that BGP finds.

:::

## Firewall and NAT

### Filtering traffic

Filter with hardware ACLs: write them in `switching.acls`, and name one in a port's `ingress_acl`. Circuit refuses the firewall's chains:

| Chain     | Why                                                                           |
| --------- | ----------------------------------------------------------------------------- |
| `input`   | V200R005 filters traffic to the switch only with a blacklist                  |
| `forward` | The switch's traffic filter checks what it switches as well as what it routes |
| `output`  | Nothing filters what the switch sends                                         |

### NAT

Circuit builds no NAT or NAT64 on VRP. Huawei's FAQ on NAT in CloudEngine switches gives NAT to the CE12800 with a firewall card only. Huawei builds NAT64 on NE routers with a CGN board.

## IPsec

Circuit refuses IPsec tunnels and remote access: the switch doesn't encrypt what it forwards.

## Quality of service

[Quality of service](/guide/qos) explains classes, trust, and schedulers. All of it is experimental here: a CE6855 took it on a spare port, but no packet crossed that port.

### Refused settings

| Refused                                             | Why, or what to write                                          |
| --------------------------------------------------- | -------------------------------------------------------------- |
| More than 8 classes                                 | A port has 8 queues                                            |
| Classes by DSCP and by PCP together                 | A port can't trust the DSCP and then the PCP. Use one of them  |
| Several strict queues                               | The switch sends the highest first, where Circuit's take turns |
| Classes beside a LAG                                | No Eth-Trunk has taken the trust settings                      |
| `scheduler` on a LAG or a VLAN interface            | The switch queues on its ports, and a LAG is not built yet     |
| `qos_trust` on a VLAN interface                     | Write it on the VLAN's ports                                   |
| `depth_packets`, and `red`, which needs it          | V200R005 sets no depth for a queue                             |
| `pcp` in a marking rule                             | `remark 8021p` works only on what the switch switches          |
| A rate limit with [two rates](/guide/qos#two-rates) | Nothing writes a DSCP on what exceeds alone                    |

### Marking

- Marking applies to what the switch routes, as Huawei's reference says of `remark dscp`.
- A rule that sets a DSCP also sets the queue of the class that lists it, as the switch sorted the packet by the DSCP it arrived with.

::: details How Circuit writes it

- Marking is Huawei's MQC: an ACL and a traffic classifier for each rule, and a traffic policy for each family, applied to all the switch receives.
- A rule that gives a `class` has a behavior of its own, which sets the class's queue with `remark local-precedence`.

:::

### Classes and trust

- The classes sort by the DSCP when a class other than the default lists one, and by the PCP otherwise.
- When they sort by the DSCP, a packet without one, such as ARP, takes the default class.
- A port that doesn't trust what the classes sort by puts every packet in the default class.
- Every port keeps the PCP a packet arrives with. The switch would otherwise write the PCP from the queue.

::: details How Circuit writes it

- `default_class` takes queue 0. The other classes take queue 1 and on, in the order `qos.classes` lists them.
- A port that trusts what the classes sort by takes the DiffServ domain `circuit`, which puts each DSCP or PCP into its class's queue.
- Every other port takes the domain `circuit-untrusted`. It trusts the PCP, as a port does by default, and puts every PCP in queue 0.
- A CE6855 committed both domains on a spare port with `commit trial`.

:::

### Schedulers

Without a scheduler, a port sends its queues as the switch does by default: the highest queue first. So the class written last in `qos.classes` goes first there.

::: details How Circuit writes it

- The strict queue is PQ, capped at its `max`.
- The weighted queues are DRR, with their `share` as weights.
- `rate` is the port's `qos lr`.

:::

### Two rates

A CE6855 takes two rates and their bursts in a CAR profile, with no action for a color. A traffic behavior's `car` takes `yellow pass service-class <class> color yellow`, but refuses `remark-dscp` there.

## Services

### DHCP server

Experimental.

- A DHCP server is an address pool. Nothing on the switch ties it to its interface.
- For a relay's clients, write a `relay` inside the server's `network`. VRP picks the pool whose network holds the relay's address, so Circuit refuses one outside it.
- A CE6855 committed a pool for a network none of its interfaces has, but no relayed request reached it.

### DHCPv6 server

The pool is the smallest prefix that holds its addresses. It leaves the rest of the prefix out, 1024 addresses at most, so write a range that fills a prefix, or nearly.

## Users and management

### Roles

`read-only` is level 1 and `operator` is level 2. Once a user or `aaa.remote_role` has one of these roles, Circuit moves some commands to another level, for the whole switch:

| Commands                                                       | Level |
| -------------------------------------------------------------- | ----- |
| `display current-configuration`, `display saved-configuration` | 1     |
| `display configuration commit list`                            | 1     |
| `display logbuffer`, `display trapbuffer`                      | 1     |
| `reboot`                                                       | 2     |
| `telnet` and `stelnet`, to other hosts                         | 3     |
| `local-user change-password`, a user's own password            | 3     |

The switch already keeps packet capture, SFTP, SCP, FTP, TFTP, and the users at level 3. With admins alone, every command keeps the switch's own level.

What still differs from the roles elsewhere:

- Both roles see the keys in the configuration, as the switch's reversible ciphers.
- Any user can change its own password at login. The switch asks "Change now?" while the password is the one an admin set. Only a password policy for the whole switch closes that, which Circuit doesn't set.
- An operator can't change what the switch keeps at level 3, such as SNMP, AAA, and the user interfaces.

### SSH keys

A user takes one key, and it must be RSA.
