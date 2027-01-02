---
description: How Circuit builds each feature on Fortinet FortiOS 6.2, with the limits, the rejected settings, and the tests.
---

# FortiOS

Circuit configures devices with Fortinet FortiOS 6.2. We tested it on an FG-3700D with FortiOS 6.2.2. Write `platform: "fortios"`. The [feature matrix](/reference/platforms#feature-matrix) shows the features that work.

<DevicePanel platform="fortios" model="FG-3700D" />

## Before the first apply

- **Hardware offload.** Circuit disables offload on each policy that accepts traffic, unless its rule has `fast_path` or you write `system.hardware_offload: true`. Marking and schedulers need traffic without offload. Refer to [Quality of service](#quality-of-service).
- **Policy-based IPsec.** Its policies come before the forward chain. Thus they match the traffic of the tunnel first, and the rules of the chain have no effect on this traffic. Refer to [Policy-based tunnels](#policy-based-tunnels).
- **NAT64.** A NAT64 rule also accepts its traffic, and the forward chain does not check this traffic. Refer to [NAT64 and DNS64](#nat64-and-dns64).
- **Roles.** `read-only` and `operator` users see secrets as encrypted values, and can open SSH and Telnet to other hosts. Refer to [Roles](#roles).
- **Version.** `diff` and `apply` stop if the device runs a version other than 6.2.
- **Rollback.** The device uses each line of a plan immediately. If the device rejects a line, Circuit removes its changes with commands, and the device does not reload. In these conditions, the device loads its saved configuration again:
    - Circuit cannot log in again, or the device closes the session.
    - The changes include a secret, and Circuit does not know the previous secret.
    - The device also rejects a command that removes the changes.
- **Reload.** The reload takes approximately two minutes. On a FortiGate 3700D, all the ports with a link stayed down after a reload, until a restart. Before an `apply`, make sure that you can use the serial console.
- **BGP policies.** If a policy changes, the plan ends with a soft clear of each neighbor that uses it. The session stays up.

## VDOMs

Without `system.vdoms`, all the configuration is in the VDOM `root`. `system.vdoms.management` puts the traffic of the device in a second VDOM. FortiGuard, NTP, DNS, and logs then go out through the routes of that VDOM.

Do these two steps manually, because Circuit does not do them:

- **Enable multi-VDOM mode.** Enter `config system global`, `set vdom-mode multi-vdom`, `end`, then `y`. This moves all the configuration into `root` and ends all login sessions. The traffic continues.
- **Move an interface into a different VDOM.** Use the console, or a session on a different interface, because your session can use the interface that you move.

If the config needs one of these steps, `diff` reports a problem and `apply` stops.

The management VDOM contains only its interfaces, its static routes, and the rules that control access to the services of the device. Circuit rejects:

- in the same config: GRE tunnels, VXLAN tunnels, and bridges
- on an interface of the management VDOM: a VRF, a rate limit, a scheduler, `qos_trust`, `urpf`, or the `local_address` of an IPsec tunnel
- a firewall, NAT, or marking rule that uses an interface of the management VDOM

## Interfaces

Ports and LAGs route, and do not switch. Circuit rejects `access_vlan`, `native_vlan`, and spanning tree on this platform. For each VLAN interface, write its VLAN in the `trunk_vlans` of one port or LAG, and only one.

The switch at the other end of a `link` can have a `native_vlan`, if no other port, LAG, or interface of that switch uses this VLAN. The tagged VLANs must be the same at the two ends.

The name of an interface has a maximum of 15 characters.

### Bridges

A `bridge` puts the full device in transparent mode. In this mode, Circuit accepts:

- only one IPv4 address on the device, for management, on an interface that is not in a bridge
- static routes with an IPv4 next hop only
- no BGP, OSPF, BFD, NAT, DHCP server, or quality of service

To disable transparent mode, use the CLI. `diff` shows the command.

### LAGs

- **New ports.** When all ports of a LAG change, the LAG keeps one previous port until the new ports are in. Its VLAN interfaces stay, and the routes and policies that use them also stay.
- **New name.** FortiOS cannot rename a LAG. If a new LAG uses a port of a LAG that is no longer in the config, `diff` reports a problem and `apply` stops. `validate` cannot find this problem, because it does not read the device. Keep the previous name, or apply first without the two LAGs. Then add the new LAG, and apply again.

### PPPoE client

This feature is experimental. A FortiGate accepted the config, its changes, and its removal, but no session came up.

- The interface does not accept a default route from the server. Write a static route through it.
- FortiOS 6.2 accepts no IPv6 static route through it.

::: details How Circuit writes it

The client is an entry of `system pppoe-interface` in root. It makes an interface with the name of the client on top of its port, LAG, or VLAN interface.

:::

### uRPF

Without `urpf`, FortiOS checks the source with Feasible Path RPF (RFC 3704). Strict uRPF is experimental. FortiOS sets it for a full VDOM. Thus write `strict` on all interfaces that have an address, other than loopbacks, for each family that they have. Circuit rejects `loose`, because FortiOS has no such mode.

### Port ACLs

An ACL on a port can only drop. Write all drop rules before the first accept rule. A rule does not accept `rate`, and cannot match a VLAN.

## Routing

### Rejected routing settings

| Rejected                                                           | Cause, or alternative                                                               |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| `tables`, `routing_table`, and `policy_routing`                    | A FortiOS policy route sends traffic to a next hop, not to a table                  |
| BGP in a VRF, and `vrf_imports`                                    | FortiOS 6.2 does not have them                                                      |
| BGP `role` and `ttl_security`                                      | FortiOS 6.2 has no roles, and does not drop packets by their TTL                    |
| `rpki`                                                             | FortiOS 6.2 has no route validation                                                 |
| `bfd` on a multihop BGP session                                    | FortiOS 6.2 runs single-hop BFD on such a session, and the other end does not reply |
| `max_prefixes.restart_after`                                       | FortiOS 6.2 keeps the session closed until you clear it manually                    |
| IPv4 routes on an IPv6 BGP session                                 | Write a session for each family                                                     |
| A policy rule without `then`                                       | FortiOS stops at the first rule that matches                                        |
| `bfd`, `passive`, and `multi_topology` in IS-IS                    | FortiOS 6.2 does not have them                                                      |
| OSPF and IS-IS keys other than MD5                                 | FortiOS 6.2 signs with MD5 only                                                     |
| A static route with a next hop that is not in an interface network | Write a next hop that is in the network of an interface                             |
| A blackhole route in a VRF                                         | A route uses the VRF of the interface through which it goes out                     |

### OSPF

- **Range cost.** You cannot set the cost of a range on FortiOS 6.2. A range gets the largest cost of its routes.
- **Point-to-multipoint links with `neighbors`.** Write `cost`, which applies to each neighbor.
- **Timers.** NBMA and point-to-multipoint links send a hello at intervals of 30 seconds, unless you set the timer. If the other end runs a different platform, write `hello_interval` and `dead_interval` on the two ends.
- **In a VRF.** OSPF is for IPv4 only, because FortiOS 6.2 runs OSPFv3 only in the default VRF.

### IS-IS leaks into level 1

This feature is experimental. A FortiGate accepted the leak, but no IS-IS neighbor sent it a route to leak. The leak goes through an access list, which matches no prefix length.

## Firewall and NAT

### Rejected firewall settings

| Rejected                                                             | Cause, or alternative                                                 |
| -------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `filter.output`                                                      | FortiOS does not filter the traffic that it sends                     |
| `untracked`                                                          | FortiOS tracks all sessions                                           |
| `connection_state` with `invalid`, or on a rule that does not accept | FortiOS is stateful, and a rule matches the first packet of a session |
| `tcp_flags` in a rule                                                | FortiOS matches no TCP flags                                          |
| `reject` in `filter.input`                                           | FortiOS drops traffic to the device without a reply. Write `drop`     |
| Source NAT by `dst_port`, or for IPv6 other than NAT64               | Central NAT matches the source port only, and translates IPv4         |
| Destination NAT without one IPv4 address in `if.dst`                 | A virtual IP replies on one address                                   |
| Destination NAT for a list of ports in `if.dst_port`                 | Write one port or one range in each rule                              |

### External address sets

An address set with the value `"external"` is a group for each family. Circuit does not change the members of the groups.

- The program that fills the group must keep one member or more, because FortiOS 6.2.2 rejects an empty group. When the program removes the last address, it must put `none` back.
- Circuit makes a new group with `none`, the factory address of 0.0.0.0/32 and ::/128. The plan identifies the group by its comment.
- The plan also keeps the address objects that are members of the group.

### TCP MSS clamp

- Write only the interface in the condition of the rule, in `if.in_interface`.
- Write a number of bytes, not `path_mtu`.
- Give all the clamps of one interface the same number.
- For IPv4 and IPv6, the clamp decreases the MSS of each SYN and SYN-ACK that comes in on the interface. A packet with a smaller MSS does not change.

::: details How Circuit writes it

A clamp is the `tcp-mss` of the interface.

:::

### CGNAT pools

Circuit rejects a deterministic pool. Write a dynamic pool. FortiOS 6.2 cannot give each subscriber `port_set_size` ports from 1024.

::: details The reasons

- The FortiOS 6.2 pool of `type fixed-port-range` gives each subscriber of a pool address an equal part of the ports from 5117 to 65532. It has no setting for the first port or for the size of a part.
- The Fortinet algorithm also gives a port after the end of a full part. Thus `circuit nat lookup` could not always find the subscriber of a port.
- The 7.0.1 CLI reference of Fortinet has `startport` and `port-per-user`.

:::

### NAT64 and DNS64

This feature is experimental. An FG-3700D accepted the config, but no traffic went through it.

- NAT64 is on for the full VDOM, with one NAT64 prefix, a /96. DNS64 uses the same prefix.
- If the config has a `nat64` rule, `dns_server` needs `dns64`. The DNS server is DNS64 when NAT64 is on.
- Each rule is a NAT64 policy, which also accepts its traffic. FortiOS checks NAT64 traffic against NAT64 policies only. `validate` shows a warning when the forward chain has rules or drops by default.

### Flood limits

An FG-3700D logged the ICMP traffic above the limit, and discarded it. `syn_proxy` and `block_source_minutes` are experimental. The device accepted these keys, but no traffic showed their effect.

- Each rule of `firewall.flood_limits` needs one `in_interface`, because 6.2.2 does not accept `any` there.
- With hardware offload, `validate` shows a warning. The NP6 chips do not offload a session that a rule matches, thus the CPU processes the full session.

:::: details How Circuit writes it

Each rule is a DoS policy for each family. The anomalies that a rule does not name stay off.

| Key                             | FortiOS                                                           |
| ------------------------------- | ----------------------------------------------------------------- |
| `tcp_syn`                       | `tcp_syn_flood`                                                   |
| `udp`                           | `udp_flood`                                                       |
| `icmp`                          | `icmp_flood`                                                      |
| `sctp`                          | `sctp_flood`                                                      |
| `tcp_syn_from_source`           | `tcp_port_scan`                                                   |
| `new_udp_sessions_from_source`  | `udp_scan`                                                        |
| `new_icmp_sessions_from_source` | `icmp_sweep`                                                      |
| `new_sctp_sessions_from_source` | `sctp_scan`                                                       |
| The session limits              | `*_dst_session` and `*_src_session`, with `ip_` for all protocols |
| `syn_proxy`                     | The `proxy` action                                                |
| `block_source_minutes`          | A quarantine of the attacker                                      |

::::

### Malformed packets and CPU protection

This feature is experimental. An FG-3700D accepted the protection engine with all limits at their largest value, and one anomaly check at `drop`. The device removed the engine settings and the check correctly, but no flood showed the packets that they discard.

::: warning CPU protection can disconnect the firewall
Before you use `cpu_protection`, connect to the console. This key can stop new connections and the management of the firewall. If the firewall does not reply, remove the key.

An FG-3700D had limits of 10000 to 150000 packets each second, and no flood. One of its four NP6 chips sent only approximately one packet each second to the CPU. New connections through its ports stopped, and the management of the firewall lost a maximum of 95% of its packets.

The cause is not known. When we removed `cpu_protection` from the config, the problem stopped immediately.
:::

- `firewall.malformed` and `system.cpu_protection` apply to all VDOMs, because Circuit writes them on each NP6 chip.
- A `cpu_protection` limit accepts 10000 to 4000000000 packets each second.
- If you do not write a type of traffic, this type keeps the factory limit. This limit is 5M packets each second for `tcp_syn`, `tcp`, and `udp`, and 1M for the other types.
- If the config does not have these keys, the chips go back to the factory settings.

::: details How Circuit writes it

Circuit writes the two keys in `config system np6`. `cpu_protection` sets the limit of the host protection engine for each type in the config, then enables the engine. `malformed` sets these anomaly checks to `drop`:

- the TCP flag checks other than `tcp-syn-data`
- the land checks and the checksum checks
- `ipv6-saddr-err`, `ipv6-daddr-err`, `ipv6-optinvld`, and `ipv6-optendpid`
- the IPv4 options source route, record route, stream, and timestamp

The other checks keep the factory settings. `ipv4-proto-err` and `ipv6-proto-err` find a protocol that the chip does not process, not a malformed packet.

:::

## IPsec

- `ike.prf` and `ike.integrity` must use the same hash.
- The key lifetimes accept 120 to 172800 seconds.

### Route-based tunnels

- In a VRF, the interface of the tunnel, its addresses, and the routes through it are in the VRF. IKE and ESP go out from `local_address`, in the routing table that contains this address.
- An IPv4 address on the tunnel needs its peer.
- `remote_identity` accepts `distinguished_name` only. FortiOS compares it with each part of the subject of the peer certificate. The full part must match. For example, `CN=branch-1` does not match `CN=branch-10`.

### Policy-based tunnels

- They run for IPv4 only. For IPv6, write a route-based tunnel.
- The policies of the tunnel come before those of `firewall.filter.forward`. They match the traffic of the selectors first, and the rules of the forward chain have no effect on this traffic.
- Each local prefix needs an interface, because FortiOS 6.2 accepts such a policy only with interface names. Circuit uses an interface if:
    - its network contains the prefix or is in the prefix
    - a static route in the prefix goes out through it

::: details How Circuit writes it

A tunnel is a phase 1 without an interface. Each traffic selector has a phase 2 and a firewall policy with `action ipsec`. The policy sends the traffic of the selector into the tunnel, and accepts the traffic of the remote end. Its `srcintf` contains the interfaces that Circuit found.

:::

### Remote access

Login with EAP is experimental. The test had no RADIUS server, thus no client logged in with EAP.

- Accept the traffic of the clients in `firewall.filter.forward`, by the addresses of the pool. A client connects only when a firewall policy accepts traffic from the tunnel.
- Write one remote access on a device.
- Write one traffic selector. If a client asks for all its traffic, FortiOS gives it only this selector.
- The name has a maximum of 15 characters, because it is also the name of the interface. No other IPsec tunnel can have the same name.
- `dns` accepts a maximum of three servers.
- `radius` accepts a maximum of three servers, all with the same `source_address` and `auth_port`.
- Circuit rejects `vrf` on a RADIUS server, because FortiOS 6.2 has no setting for it.
- Circuit rejects `acct_port`, because FortiOS 6.2 does not always print it.

::: details How Circuit writes it

- Remote access is a dial-up phase 1, `type dynamic` with `mode-cfg`, and a phase 2 for the traffic selector. Each of them has the name of the remote access, in root.
- With certificates, the `user peer` of the CA accepts the clients.
- With EAP, the RADIUS servers are one entry with the name of the remote access, and an accounting server for each. They are in a user group with its name and `-users`.

:::

## Quality of service

FortiOS marks and sorts sessions, not packets, and a session gets one shaping policy. Circuit does not build marking and schedulers for transparent mode. Circuit also rejects:

| Rejected                                                                          | Cause                                                                                                                 |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Marking or classes with a `rate_limit`                                            | Each of them needs the one shaping policy of the session.                                                             |
| Marking or a scheduler with `system.hardware_offload: true` or a `fast_path` rule | FortiOS does not shape offloaded traffic, and no test showed a mark on an offloaded session.                          |
| `pcp` in a marking rule                                                           | FortiOS 6.2 sets a PCP only in a firewall policy.                                                                     |
| Classes by PCP, and trust in the PCP                                              | FortiOS 6.2 matches no PCP in a shaping policy.                                                                       |
| `red`                                                                             | It needs the percentage of packets to discard at the maximum threshold, `red-probability`. Circuit has no key for it. |
| A burst in `rate_limit`                                                           | FortiOS has no setting for it. Write only a rate, as an integer in kbit/s.                                            |
| [`rate_limit.per_prefix`](/guide/qos)                                             | For a session from the internet, FortiOS counts the traffic of the remote end, not of the customer.                   |
| Policing with two rates (RFC 2698)                                                | FortiOS marks by the rate that it measures, with no burst.                                                            |

::: details More data about these causes

- The 6.2.1 release notes of Fortinet list bug 469798. An egress shaping profile does not shape offloaded traffic.
- The per-IP shaper counts all packets of a session, in the two directions, against the address that started the session.
- A traffic shaper marks the traffic above its `exceed-bandwidth` with `exceed-dscp`. However, RFC 2698 uses two buckets of tokens.

:::

### Marking

- The first rule that matches the first packet of a session marks all packets of the session that go in the same direction. The replies keep their DSCP.
- The rule also gives the session its class. This is the `class` of the rule, or the class of the DSCP that the rule sets.

::: details How Circuit writes it

Each rule is a shaping policy.

:::

### Classes and trust

`qos_trust` is experimental.

- The first packet of a session sets its class. All packets of the session get that class, in the two directions.
- The DSCPs of a class have an effect only on the interfaces that trust the DSCP.
- The traffic that the firewall sends matches no shaping policy, thus it gets `default_class`.
- FortiOS 6.2 accepts a maximum of 30 classes.

::: details How Circuit writes it

- A class is a traffic class. The numbers start at 2, in the sequence of `qos.classes`.
- Each DSCP that a class lists is a shaping policy for each family, after the marking rules. Its `srcintf` contains the interfaces that trust the DSCP.

:::

### Schedulers

- Write the `rate` of the scheduler, as an integer in kbit/s, and the `max` of each strict queue.
- A strict queue keeps its `max`, which must be an integer percentage of the rate.
- A weighted queue keeps its share of the rate that the strict queues do not keep, rounded down to an integer percentage. This share must be 1% or more.
- In the Fortinet handbook, FortiOS gives the rate that no queue uses to the queues by priority. If queues have the same priority, the rate that each queue keeps sets its part.
- `depth_packets` accepts 5 to 10000 packets. The default is 1000.
- An interface without `scheduler` sends one queue, first in first out.

::: details How Circuit writes it

A scheduler is a shaping profile with its name, of the type that queues. Its `rate` is the `outbandwidth` of the interface. A strict queue is priority `top`, and a weighted queue is priority `low`. The depth of a queue is the `limit` of its shaping entry.

:::

## Services

A DHCP or DHCPv6 server accepts a maximum of four DNS servers, and a DHCPv6 server needs a `pool`. A loopback does not accept a DHCP relay.

### DHCP server for a relay's clients

- Write the server on the interface where the requests come in, with the network behind the relay.
- `relay` must be in `network`. FortiOS 6.2 replies from the server with the network that contains the address of the relay, `giaddr`.
- FortiOS replies to all relays in `network` with the same data. The setting for the address of one relay, `relay-agent`, comes in FortiOS 7.4.
- A client that is directly on that interface gets no address from such a server.

### Option 82

This feature is experimental. An FG-3700D accepted the two values of the setting, and the plan was empty after each change and removal. However, no client sent a request through the relay.

- A FortiGate relay adds Option 82 by default. Without `relay_agent_information`, Circuit disables it.
- Two relays on one interface must have the same `relay_agent_information`.
- The Fortinet documentation does not give the contents of the circuit ID.

::: details How Circuit writes it

The setting is `dhcp-relay-agent-option` on the interface.

:::

## Users and management

- `management.https` also opens the API. Circuit rejects `management.api` and `management.api_tls`.
- A user can have a maximum of three SSH keys.

### Roles

Administrators with the roles `read-only` and `operator` logged in through SSH to an FG-3700D on 6.2.2, and we tested the permissions of each role.

| Permission of a user                               | `read-only`                           | `operator`                            |
| -------------------------------------------------- | ------------------------------------- | ------------------------------------- |
| Read the administrators                            | Yes, but not those with `super_admin` | Yes, but not those with `super_admin` |
| Change administrators, or the password of the user | No                                    | No                                    |
| Back up or restore the configuration               | No                                    | No                                    |
| Clear sessions                                     | No                                    | No                                    |
| Reboot                                             | No                                    | Yes                                   |

FortiOS 6.2 cannot prevent these actions:

| Action                                                                | Role          |
| --------------------------------------------------------------------- | ------------- |
| Read each secret in the data that they can read, as `ENC` and a value | The two roles |
| Open SSH and Telnet to other hosts                                    | The two roles |
| Capture traffic with `diagnose sniffer packet`                        | `operator`    |
| `execute shutdown`, `erase-disk`, and `disconnect-admin-session`      | `operator`    |

::: warning The protection of the secrets is weak

Do not show these encrypted values to persons that you do not trust. `private-data-encryption` is off in the factory setting. The Fortinet advisory FG-IR-19-007 tells you that FortiOS then encrypts the values with a key that is a part of FortiOS.

:::

::: details How Circuit writes it, and the limits of 6.2

- Circuit writes the profiles `circuit-read-only` and `circuit-operator`.
- In multi-VDOM mode, each profile has `scope global`, thus it applies to the full device. A profile of one VDOM has no access to the global settings or to the management VDOM. Its users cannot log in through the management VDOM.
- In single-VDOM mode, a profile has no scope. We did not test this mode on a device.
- 6.2 has no permission for `execute ssh` and `execute telnet`. The reply to `set system-execute-ssh` is `command parse error`. FortiOS 7.2.1 adds one.
- The sniffer comes with the permission to change the settings of the firewall (`fwgrp`). If Circuit divides `fwgrp` into its parts, the user cannot run the sniffer. However, the user then cannot change IP pools, shapers, and traffic classes.
- 6.2 has no permission for `diagnose`. The reply to `set system-diagnostics` is `command parse error`. FortiOS 6.4.0 adds one.
- Reboot comes with the system settings (`cfg` of `sysgrp`), and these also give the three commands in the table.

:::

### Services in a VRF

- A management service replies on the interfaces of its VRF. If it has no VRF, it replies on the interfaces of the main routing table. SSH replied in a VRF of a test VDOM.
- Traps, NTP, DNS, syslog, and RADIUS cannot go out through a VRF. FortiOS 6.2 gives them a source address only, and the 7.6.1 CLI reference of Fortinet adds `vrf-select` to each.
- In a test, a RADIUS request from an address in a VRF used the route of the main routing table.

::: details How Circuit writes it

The `allowaccess` of each interface lists the services of its VRF.

:::

### Revoked certificates

- The FortiGate fetches the `crl_url` of a CA immediately when the plan adds it. Fortinet documents a new fetch after the list expires, at the next update time in the list.
- In multi-VDOM mode, the list comes through the routes of root, not of the management VDOM, because the certificates are in root.
- OCSP (RFC 6960) is not available in Circuit. No FortiGate in CI could test it.

::: details How Circuit writes it

The list is an entry of `vpn certificate crl`, with the name of the CA.

:::

## Monitoring

- `monitoring.syslog` accepts a maximum of four collectors.
- `monitoring.flow_export` accepts one collector, and sends sFlow or NetFlow 9, not IPFIX. sFlow needs `sampling`, from 10 to 99999. NetFlow does not accept `sampling`.
- An SNMPv3 user accepts SHA1 or MD5, not SHA-256.

### SNMP in a VRF

This feature is experimental, because the test had no SNMP manager. SNMP replies on the interfaces of its VRF, as [a management service](#services-in-a-vrf) does. Its traps cannot go out through a VRF.
