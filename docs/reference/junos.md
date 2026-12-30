---
description: What Circuit does on Juniper Junos, what it refuses, and what is still experimental on a QFX5100.
---

# Junos

Junos 21.3 and 21.4, tested on a QFX5100-48S-6Q with Junos 21.4R3. Write `platform: "junos"`.

The [feature matrix](/reference/platforms#feature-matrix) lists every feature. This page explains the ones with a limit.

## Before the first apply

- **Root.** The config needs a user `root` with a password. Connect as another user: Circuit refuses `root` as `connection.user`, because root logs in to a shell.
- **Version check.** `diff` and `apply` stop if the switch runs a version Circuit doesn't support.
- **Only the QFX5100-48S-6Q.** Another model needs its port list added. See [Contributing](/contributing).
- **Experimental features.** Many only passed Junos's `commit check`, and were never committed. Circuit stops on them unless you add `--experimental`.

How a change goes live and rolls back is in [Make a change](/guide/apply#not-locking-you-out).

## Modules

A 10G port is `ge-0/0/N` to the switch with a 1G module in it, and `xe-0/0/N` with a 10G one. Circuit sets up one, by the port's `speed`, and turns the other off. When the two don't agree, the port is down.

`diff` and `apply` read the modules, and warn you about a port that has:

- `speed: "1g"` and a 10G module
- no `speed` and a 1G module

It's only a warning, so you can change the config before the module. Circuit says nothing about an empty port, a 40G port, or a copper 10G module, which can also run at 1G. If it can't read the modules, it says so and goes on.

## Reading the PFE

The packet forwarding engine (PFE) reads more of a port's module than the CLI shows. `circuit exec` runs its `show` commands:

```sh
circuit exec tor-01 'request pfe execute target fpc0 command "show sfp list"'
```

| PFE command                            | Reads                                        |
| -------------------------------------- | -------------------------------------------- |
| `show sfp list`                        | Each SFP the switch sees, with its index     |
| `show sfp <index>`                     | The EEPROM of one SFP                        |
| `show ala88e1111 <index> register all` | The registers of the PHY inside a copper SFP |

Write it as above: one `show` command, in full words, to one `fpc<number>`. After it, Circuit takes only the pipes `no-more`, `count`, `match`, `except`, and `find`, with one word to look for. It refuses every other PFE command, as `set`, `test`, and `clear` can change the hardware.

## Routing

### Policy routing

Experimental: a QFX5100 took it in `commit check`. It is Juniper's filter-based forwarding.

- It applies to what the switch routes, not to what it sends itself.
- It works on VLAN interfaces, routed ports, and tunnels of the main table that have an address of the rule's family.
- The rules of one table all fall back alike.
- A table whose rules fall back to main takes no default route of its own.

| Refused                                                 | Why                                           |
| ------------------------------------------------------- | --------------------------------------------- |
| A BGP session's `routing_table`                         | Junos puts no BGP session's routes in a table |
| Policy routing beside `qos.marking`                     | An interface takes one filter of each family  |
| Policy routing beside an `ingress_acl` on a routed port | An interface takes one filter of each family  |

::: details How Circuit writes it

- A table is a `virtual-router` routing instance without interfaces, as the switch has no `forwarding` instance.
- A RIB group puts the main table's interface routes in each table. So a table's routes reach their next hops, and the networks the switch is on stay reachable from it.
- A filter of each family sends what a rule matches to its table.
- The fallback to main is a default route to the main table.

:::

### GTSM

Experimental, on single-hop eBGP sessions only. A QFX5100 took it in `commit check`.

- Circuit writes `ttl 255` on the session. A term of the loopback's filter drops BGP from the neighbor when it arrives with another TTL or hop limit.
- Juniper doesn't say whether that filter sees the TTL a packet arrived with, or one less.

### MPLS

MPLS with LDP is experimental. While it is, Circuit refuses RSVP-TE.

### EVPN over VXLAN

Experimental. Juniper documents a QFX5100 as a VTEP that bridges its VXLAN segments and routes none.

- Write one segment at most.
- Its `local_address` is the main loopback's one IPv4 address.
- It needs one import and one export route target.
- No VLAN interface can route the segment's VLAN.
- A neighbor that carries `l2vpn-evpn` may carry `ipv4` or `ipv6` beside it. Its policies see the `ipv4` and `ipv6` routes only.

Circuit writes the segment in the default switch, which is one EVPN instance with one route distinguisher. That is why there is only one segment.

The test switch lacks the `evpn-vxlan` and `vxlan` licenses. It still took the config in `commit check`.

## Firewall and NAT

A QFX5100 has no NAT, and so no NAT64: Juniper's Feature Explorer lists none for it on 21.4. NAT64 runs on SRX firewalls, and on MX routers with a services card.

## IPsec

Circuit refuses IPsec tunnels and remote access: the switch doesn't encrypt what it forwards.

## Quality of service

[Quality of service](/guide/qos) explains classes, trust, and schedulers. All of it is experimental here: a QFX5100 passed `commit check`, but nothing was committed.

### Refused settings

| Refused                                             | Why, or what to write                                                                      |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| More than 8 classes                                 | Each class takes one queue                                                                 |
| Classes by DSCP and by PCP together                 | A port with a DSCP classifier sorts IP by the DSCP alone. Use one of them                  |
| A scheduler's `rate`                                | The switch doesn't shape a port                                                            |
| Several strict queues                               | Juniper doesn't document them as taking turns on a QFX5100. Write one                      |
| A strict queue's `max` on a LAG                     | The switch shapes each member                                                              |
| `scheduler` or `qos_trust` on a VLAN interface      | Write it on the VLAN's ports                                                               |
| `depth_packets` and `red`                           | A queue is a part of the port's buffer, in percent of the bytes, and RED counts in percent |
| `pcp` in a marking rule                             | A PCP is set for every packet of a class, switched ones too                                |
| Marking beside an `ingress_acl` on a routed port    | The port takes no second filter                                                            |
| Marking by `in_interface`                           | Not built                                                                                  |
| Marking by the interface a packet leaves through    | The filter works where packets arrive                                                      |
| A rate limit with [two rates](/guide/qos#two-rates) | It would rewrite the DSCP of what passes within `cir` too                                  |

### Marking

- Marking applies to routed packets, on each VLAN interface, routed port, and tunnel where they arrive.
- A rule that sets a DSCP also sets the class of that DSCP, because the switch sorts a packet as it arrives.

::: details How Circuit writes it

- Marking is a filter for each family, `circuit-marking` and `circuit-marking-v6`.
- A term for each rule sets the DSCP, and the forwarding class of its `class`.
- The filter also sees what the switch receives itself. That changes nothing the switch sends.
- A QFX5100 sets a PCP only with a rewrite rule on the port a packet leaves through.

:::

### Classes and trust

- When classes sort by PCP, a port without tags sorts every packet as PCP 0. A trunk sorts IP by its PCP too.
- A port or LAG that doesn't trust what the classes sort by puts every packet in the default class.

::: details How Circuit writes it

- Each class is a forwarding class. Its queue is its place in `qos.classes`.
- A port or LAG that trusts what the classes sort by takes the classifiers named `circuit`: one by DSCP, which lists all 64, or one by PCP.
- Every other port or LAG takes `circuit-untrusted`: two classifiers that put every DSCP and PCP in the default class.
- Without a classifier, a QFX5100 port takes a default one. Juniper's QFX pages say it trusts the DSCP on a routed port and the PCP on a trunk.

:::

### Schedulers

- Broadcast, multicast, and flooded frames leave from a queue of their own, `mcast`, which no class holds. `validate` warns about it.
- In the test on a QFX5100, a change and a removal each left an empty plan.

::: details How Circuit writes it

- Each port and LAG that takes a scheduler gets a scheduler map of its name.
- A strict queue is `strict-high`, and its `max` is a `shaping-rate`.
- A weighted queue's `share` is its `transmit-rate` in percent, which also weighs what the queues share.

:::

### Two rates

A QFX5100's two-rate policer gives what passes above `cir` a loss priority, medium-high. Only a rewrite rule on the port a packet leaves through writes a DSCP by it. Juniper's QFX pages have such a rule write the DSCP of every class the port sends.

## Services

### DHCP server for a relay's clients

Experimental. A QFX5100 took a pool for a relay's clients beside one for its own in `commit check`, but no relayed request reached it.

- Write a `relay` inside the server's `network`. Junos picks the pool whose network holds the relay's address, so Circuit refuses one outside it.
- The servers of one interface share one group, as a second group on an interface fails `commit check`.

### Option 82 on a DHCP relay

Experimental: no QFX5100 has tried it.

- The circuit ID is the port and its VLAN. There is no remote ID.
- Circuit writes `relay-option-82 circuit-id` in the relay's group.

## Users and management

### Roles

Circuit writes the login classes `circuit-read-only` and `circuit-operator`. Both were proven with a test user of each on a QFX5100.

| A user can                                    | `read-only` | `operator`                    |
| --------------------------------------------- | ----------- | ----------------------------- |
| Read the configuration and the state          | Yes         | Yes                           |
| Run ping, traceroute, and `monitor interface` | Yes         | Yes                           |
| Change the configuration                      | No          | Yes, but not users or secrets |
| Set a protocol's key, such as OSPF's          | No          | Yes, but sees `SECRET-DATA`   |
| Run `request system reboot`                   | No          | Yes                           |
| See SNMP communities and trap groups          | No          | No                            |
| Read the log files                            | No          | No                            |

- `show log messages` answers both with `could not open 'messages'`.
- Both are denied `clear`, `file`, the operational `load` and `save`, `monitor traffic`, `op`, every other `request`, and `test`. Each changes the device or reaches other hosts.

::: details How Circuit writes it

- Read-only has the permissions `view`, `view-configuration`, and `trace`, which is for `monitor interface`.
- An operator also has `configure` and every `-control` permission but two. `admin-control` is for the users. `secret-control` is for the secrets and the login message.
- Ping, traceroute, and the operator's reboot are allowed as single commands. The `network` permission also opens SSH and Telnet, and `maintenance` also starts a shell.
- The denied commands come with a permission the classes have. With `view` alone, `test interface restart-auto-negotiation` restarts a link.
- SNMP communities and trap groups are denied because a community's name shows to a user without the `secret` permission.

:::
