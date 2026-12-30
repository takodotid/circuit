---
description: How Circuit runs on Juniper Junos, the settings that it rejects, and the features that are experimental on a QFX5100.
---

# Junos

Circuit runs on Junos 21.3 and 21.4. The test device was a QFX5100-48S-6Q with Junos 21.4R3. Write `platform: "junos"`.

The [feature matrix](/reference/platforms#feature-matrix) contains all the features. This page is about the features that have a limit.

<DevicePanel platform="junos" model="QFX5100-48S-6Q" />

## Before the first apply

- **Root.** The config needs a user `root` with a password. Connect as a different user. Circuit rejects `root` as `connection.user`, because root logs in to a shell.
- **User names.** Circuit rejects the names that Junos keeps for system accounts: `bind`, `daemon`, `kmem`, `nobody`, `operator`, `sshd`, `tty`, and `uucp`. With `system.aaa`, Circuit also rejects `remote`.
- **Ports.** Circuit disables each port that the config does not contain.
- **Version check.** If the switch runs a version that Circuit does not accept, `diff` and `apply` stop.
- **Only the QFX5100-48S-6Q.** To use a different model, add its port list to Circuit. Refer to [Contributing](/contributing).
- **Experimental features.** Many features passed only the `commit check` of Junos. We did not commit them. Circuit stops on these features, unless you add `--experimental`.
- **Other changes.** `apply` locks the candidate configuration. If a different user has the lock, or has changes that are not committed, `apply` fails.

[Make a change](/guide/apply#not-locking-you-out) shows how Circuit applies a change, and how the switch goes back to the previous config.

## Modules

The name of a 10G port is `ge-0/0/N` with a 1G module, and `xe-0/0/N` with a 10G module. Circuit uses the `speed` of the port to configure one name, and disables the other name. If `speed` and the module do not agree, the port is down.

`diff` and `apply` read the modules. They show a warning for a port that has:

- `speed: "1g"` and a 10G module
- No `speed`, and a 1G module.

This is only a warning. Thus you can change the config before you change the module. Circuit shows no warning for these ports:

- An empty port
- A 40G port
- A port with a copper 10G module, which can also run at 1G.

If Circuit cannot read the modules, it shows a message and continues.

## Commands for the PFE

The packet forwarding engine (PFE) reads more data from the module of a port than the CLI shows. `circuit exec` runs its `show` commands:

```sh
circuit exec tor-01 'request pfe execute target fpc0 command "show sfp list"'
```

| PFE command                            | Data                                             |
| -------------------------------------- | ------------------------------------------------ |
| `show sfp list`                        | Each SFP that the switch detects, with its index |
| `show sfp <index>`                     | The EEPROM of one SFP                            |
| `show ala88e1111 <index> register all` | The registers of the PHY in a copper SFP         |

Write the command as in the sample: one `show` command, in full words, to one `fpc<number>`. After the command, Circuit accepts only the pipes `no-more`, `count`, `match`, `except`, and `find`. Write one word to find after `match`, `except`, or `find`.

Circuit rejects all other PFE commands, because `set`, `test`, and `clear` can change the hardware.

## Interfaces and switching

| Rejected                                                          | The cause, or the alternative                               |
| ----------------------------------------------------------------- | ----------------------------------------------------------- |
| Two of `ingress_acl`, `ethertypes`, and `bound_to` on one port    | A port accepts one filter                                   |
| Different `storm_control` limits for each type, or a limit in pps | A port accepts one limit for all types, as a percentage     |
| `urpf` with `loose`                                               | Juniper does not show this mode for the QFX5100. Use strict |
| VRRP for IPv6                                                     | Circuit does not have this feature                          |
| A second loopback in one routing table                            | Junos accepts one                                           |
| An `mtu` on a VLAN interface above the MTU of the VLAN ports      | The ports cannot transmit the larger packets                |
| A `switching.stp.priority` that is not a multiple of 4096         | The priority has steps of 4096                              |
| A `speed` other than `"1g"`                                       | The only alternative speed is for a 1G module in a 10G port |
| Switching settings on a management port                           | A management port only routes                               |

If the source of a packet has two or more equal-cost routes, a QFX switch does not check the packet with `urpf`.

## Routing

### BGP sessions and policies

If a session has no import policy or no export policy, Circuit gives it the policy `circuit-reject-all` in that direction.

| Rejected                                                         | The cause, or the alternative                                           |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `role`                                                           | Juniper has BGP roles from 25.2R1                                       |
| `keepalive`                                                      | Junos keeps it at a third of `hold_time`                                |
| `graceful_restart` on only some neighbors, or together with OSPF | Junos enables it for all sessions, and also for OSPF                    |
| `max_prefixes.restart_after` that is not in full minutes         | Write a multiple of 60 seconds                                          |
| Only one of `route_reflector_client` and `cluster_id`            | Junos keeps the cluster ID on the sessions of the clients               |
| IPv4 routes through an IPv6 session                              | Write a session for each family                                         |
| A policy that matches `rpki`, on a session in a VRF              | Circuit configures route validation only in the main routing table      |
| A prefix set with IPv4 and IPv6 prefixes                         | A policy rule gets its family from the set. Write a set for each family |

### OSPF and IS-IS keys

- OSPF signs only with MD5.
- IS-IS signs only with HMAC-MD5 or HMAC-SHA-1, with key IDs from 0 to 63. HMAC-SHA-1 is experimental.

### Policy routing

This feature is experimental: a QFX5100 accepted it in `commit check`. Juniper calls it filter-based forwarding.

- Policy routing applies to the traffic that the switch routes. It does not apply to the traffic that comes from the switch.
- It works on VLAN interfaces, routed ports, routed LAGs, and tunnels. They must be in the main routing table, and must have an address of the same family as the rule.
- All the rules of one table must have the same fallback.
- If the rules of a table have the fallback `main`, you cannot write a default route in that table.

| Rejected                                                       | The cause                                                                                                                                       |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| The `routing_table` of a BGP session                           | Circuit does not have this feature. A session of the main routing table can fill a different table only through a RIB group. We did not test it |
| Policy routing together with `qos.marking`                     | An interface accepts one filter for each family                                                                                                 |
| Policy routing together with an `ingress_acl` on a routed port | An interface accepts one filter for each family                                                                                                 |

::: details How Circuit writes it

- A table is a `virtual-router` routing instance without interfaces, because the switch has no `forwarding` instance.
- A RIB group puts the interface routes of the main routing table in each table. Thus the routes of a table can get to their next hops. The networks of the switch also stay available from the table.
- A filter for each family sends the traffic that a rule matches to the table of the rule.
- The fallback `main` is a default route to the main routing table.

:::

### GTSM

The Generalized TTL Security Mechanism (GTSM) is experimental, and is only for single-hop eBGP sessions. A QFX5100 accepted it in `commit check`.

- Circuit writes `ttl 255` on the session. A term in the filter of the loopback checks the BGP packets from the neighbor. If a packet comes with a different TTL or hop limit, the term drops the packet.
- The documentation of Juniper does not show which TTL that filter gets. It can be the TTL with which the packet came, or one less.

### MPLS

MPLS with LDP is experimental, and is only for IPv4. `ldp.lsr_id` must be the same address as `routing.router_id`. Circuit rejects:

- RSVP-TE
- L3VPN, VPLS, and pseudowires
- LDP for IPv6
- `targets`, `neighbors`, `import_policy`, and `export_policy` in `ldp`.

### EVPN over VXLAN

This feature is experimental. The documentation of Juniper shows a QFX5100 as a VXLAN tunnel endpoint (VTEP) that bridges its VXLAN segments, but does not route them.

- Write a maximum of one segment, on UDP port 4789.
- The `local_address` of the segment must be the one IPv4 address of the main loopback.
- The segment needs one import route target and one export route target.
- The VLAN of the segment cannot have a VLAN interface. It cannot be a private VLAN or a QinQ VLAN.
- A neighbor with `l2vpn-evpn` can also have `ipv4` or `ipv6`. Its policies apply only to the `ipv4` and `ipv6` routes.
- A neighbor with `l2vpn-evpn` cannot have `max_prefixes`.

Circuit writes the segment in the default switch, which is one EVPN instance with one route distinguisher. Thus there is only one segment.

The test switch does not have the `evpn-vxlan` and `vxlan` licenses. However, it accepted the config in `commit check`.

## Firewall and NAT

Circuit rejects all of `firewall` on this platform. Use these settings as an alternative:

- To limit the hosts that can connect to the switch, use the `allow` lists in `management`. Circuit writes them as filters on the loopback, `circuit-services` and `circuit-services-v6`.
- To filter the traffic on a port, use `ingress_acl`.

A QFX5100 has no NAT, and thus no NAT64. The Feature Explorer of Juniper shows no NAT for it on 21.4. NAT64 runs on SRX firewalls, and on MX routers with a services card.

## IPsec

Circuit rejects IPsec tunnels and remote access, because the switch does not encrypt the traffic that it forwards.

## Quality of service

For classes, trust, and schedulers, refer to [Quality of service](/guide/qos). All of them are experimental here: a QFX5100 accepted them in `commit check`, but we did not commit them.

### Rejected settings

| Rejected                                                                    | The cause, or the alternative                                                                              |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| More than 8 classes                                                         | Each class uses one queue                                                                                  |
| Classes by DSCP together with classes by PCP                                | A port with a DSCP classifier sorts IP only by the DSCP. Use one of them                                   |
| Classes together with a QinQ VLAN                                           | The switch does not classify the frames of a QinQ VLAN                                                     |
| The `rate` of a scheduler                                                   | The switch does not shape a port                                                                           |
| More than one strict queue                                                  | The documentation of Juniper does not show that the strict queues of a QFX5100 send in turn. Write one     |
| The `max` of a strict queue on a LAG                                        | The switch shapes each member                                                                              |
| `scheduler` or `qos_trust` on a VLAN interface                              | Write it on the ports of the VLAN                                                                          |
| `depth_packets` and `red`                                                   | A queue is a part of the buffer of the port, as a percentage of the bytes. RED also counts as a percentage |
| `pcp` in a marking rule                                                     | The switch sets a PCP for each packet of a class, and also for the packets that it switches                |
| Marking together with an `ingress_acl` on a routed port                     | The port does not accept a second filter                                                                   |
| Marking by `in_interface`                                                   | Circuit does not have this feature                                                                         |
| Marking by the interface through which a packet goes out                    | The filter works where packets come in                                                                     |
| `rate_limit.output`                                                         | The switch does not shape a port. Limit the traffic where it comes in, or on the device at the other end   |
| `rate_limit.per_prefix`                                                     | The switch ignores the policer for each prefix                                                             |
| `rate_limit.input` on a VLAN interface or a routed port                     | Circuit does not have this feature. Write it on a port or LAG that switches                                |
| `rate_limit.input`, or the `rate` of an ACL, without a burst (`bc`)         | A policer needs a burst. The error recommends a value                                                      |
| `rate_limit.input` together with `ingress_acl`, `ethertypes`, or `bound_to` | The port accepts one filter                                                                                |
| A rate limit with [two rates](/guide/qos#two-rates)                         | It also changes the DSCP of the traffic that is not above `cir`                                            |

### Marking

- Marking applies to routed packets. It works where the packets come in: on each VLAN interface, routed port, routed LAG, and tunnel.
- A rule that sets a DSCP also sets the class of that DSCP, because the switch sorts a packet when the packet comes in.

::: details How Circuit writes it

- Marking is a filter for each family, `circuit-marking` and `circuit-marking-v6`.
- Each rule has a term. The term sets the DSCP, and the forwarding class of its `class`.
- The filter also applies to the traffic that goes to the switch. This does not change the traffic that the switch sends.
- A QFX5100 sets a PCP only with a rewrite rule on the port through which a packet goes out.

:::

### Classes and trust

- If the classes sort by PCP, a port without tags sorts each packet as PCP 0. A trunk also sorts IP by its PCP.
- If a port or LAG does not trust the mark by which the classes sort, it puts each packet in the default class.

::: details How Circuit writes it

- Each class is a forwarding class. The number of its queue is its position in `qos.classes`.
- A port or LAG that trusts the mark uses the classifiers with the name `circuit`. The DSCP classifier contains all 64 DSCPs.
- All other ports and LAGs use `circuit-untrusted`: two classifiers that put each DSCP and each PCP in the default class.
- Without a classifier, a QFX5100 port uses a default classifier. The QFX pages of Juniper show that this classifier trusts the DSCP on a routed port, and the PCP on a trunk.

:::

### Schedulers

- Broadcast, multicast, and flooded frames go out from a different queue, `mcast`. No class has this queue. `validate` shows a warning about it.
- In the test on a QFX5100, the plan was empty after a change, and also after a removal.

::: details How Circuit writes it

- Each port and LAG with a scheduler gets a scheduler map that has the name of the port or LAG.
- A strict queue is `strict-high`, and its `max` is a `shaping-rate`.
- The `share` of a weighted queue is its `transmit-rate` as a percentage. It is also the weight of the queue when the queues share the port.

:::

### Two rates

The two-rate policer of a QFX5100 gives a loss priority, medium-high, to the traffic above `cir`. Only a rewrite rule can write a DSCP from that priority. The rule is on the port through which a packet goes out. The QFX pages of Juniper show that such a rule writes the DSCP of each class that the port sends.

## Services

### DHCP server for a relay's clients

This feature is experimental. In `commit check`, a QFX5100 accepted a pool for the clients of a relay together with a pool for its local clients. The switch did not get a request from a relay in this test.

- Write a `relay` that is in the `network` of the server. Junos selects the pool with the network that contains the address of the relay. Thus Circuit rejects a relay that is not in the network.
- The servers of one interface share one group, because `commit check` rejects a second group on an interface.
- Circuit rejects a DHCP server and a DHCP relay on the same interface.

### Option 82 on a DHCP relay

This feature is experimental: we did not test it on a QFX5100.

- The circuit ID is the port and its VLAN. There is no remote ID.
- Circuit writes `relay-option-82 circuit-id` in the group of the relay.

## Users and management

### Roles

Circuit writes the login classes `circuit-read-only` and `circuit-operator`. We tested each class with a user on a QFX5100.

| Permission                                    | `read-only` | `operator`                               |
| --------------------------------------------- | ----------- | ---------------------------------------- |
| Read the configuration and the state          | Yes         | Yes                                      |
| Run ping, traceroute, and `monitor interface` | Yes         | Yes                                      |
| Change the configuration                      | No          | Yes, but not the users or the secrets    |
| Set the key of a protocol, such as OSPF       | No          | Yes, but the operator sees `SECRET-DATA` |
| Run `request system reboot`                   | No          | Yes                                      |
| Read the SNMP communities and trap groups     | No          | No                                       |
| Read the log files                            | No          | No                                       |

- For the two roles, `show log messages` gives the error `could not open 'messages'`.
- Junos denies these commands to the two roles, because each of them can change the device or connect to other hosts:
    - `clear`, `file`, `op`, and `test`
    - The `load` and `save` commands in operational mode
    - `monitor traffic`
    - All other `request` commands.

::: details How Circuit writes it

- The role `read-only` has the permissions `view`, `view-configuration`, and `trace`. `monitor interface` needs `trace`.
- The role `operator` also has `configure`, and each `-control` permission other than `admin-control` and `secret-control`. `admin-control` is for the users, and `secret-control` is for the secrets.
- The login message also needs `admin-control`. Circuit lets an operator change the message with `allow-configuration`.
- Circuit permits ping, traceroute, and the reboot of the operator as one command each. The `network` permission also opens SSH and Telnet, and `maintenance` also starts a shell.
- The commands that Circuit denies come with a permission of the classes. With only `view`, `test interface restart-auto-negotiation` restarts a link.
- Circuit denies SNMP communities and trap groups, because Junos shows the name of a community to a user without the `secret` permission.

:::

### Management services

- Of the management services, only the REST API can run in a VRF. Circuit also rejects `vrf` on `system.dns` and `monitoring.snmp`.
- `system.ntp.servers` accepts only addresses, unless the switch is also an NTP server. The filter that stops other NTP hosts needs addresses.
- Telnet, FTP, and SNMP listen only on their standard ports.
- `monitoring.flow_export` sends only sFlow, and needs `sampling`.
