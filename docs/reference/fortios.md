---
description: What to know before you run Circuit on Fortinet FortiOS 6.2, feature by feature.
---

# FortiOS

Fortinet FortiOS 6.2, `platform: "fortios"`. Tested on a FG-3700D with FortiOS 6.2.2. The [feature matrix](/reference/platforms#feature-matrix) lists what works.

## Before the first apply

- **Hardware offload.** Marking and schedulers need `system.hardware_offload: false`, which turns offload off on each policy that accepts. See [Quality of service](#quality-of-service).
- **Policy-based IPsec.** Its policies come before the forward chain, so they take the tunnel's traffic whatever the chain says. See [Policy-based tunnels](#policy-based-tunnels).
- **NAT64.** A NAT64 rule also lets its traffic through, and the forward chain doesn't check it. See [NAT64 and DNS64](#nat64-and-dns64).
- **Roles.** `read-only` and `operator` users see secrets as encrypted values, and can open SSH and Telnet to other hosts. See [Roles](#roles).
- **Version.** `diff` and `apply` stop if the device runs another version than 6.2.

## Interfaces

### LAGs

- **New ports.** When every port of a LAG changes, the LAG keeps one old port until the new ones are in. Its VLAN interfaces, and the routes and policies that use them, stay.
- **New name.** FortiOS can't rename a LAG. `diff` reports a problem, and `apply` stops, when a new LAG takes a port of one the config no longer has. `validate` can't tell, as it doesn't read the device. Keep the old name, or apply once without either LAG, then add the new one.

### PPPoE client

Experimental: a FortiGate took the config, its changes, and its removal, but no session came up.

- The interface takes no default route from the server: write a static route through it.
- FortiOS 6.2 takes no IPv6 static route through it.

::: details How Circuit writes it

The client is an entry of `system pppoe-interface` in root. It makes an interface named after the client over its port, LAG, or VLAN interface.

:::

## Routing

### OSPF

- **Range cost.** FortiOS 6.2 has none. A range takes the largest cost inside it.
- **Point-to-multipoint links with `neighbors`.** Write `cost`, which each neighbor takes.
- **Timers.** NBMA and point-to-multipoint links say hello every 30 seconds unless set. When the other end runs another platform, write `hello_interval` and `dead_interval` on both ends.
- **In a VRF.** OSPF is for IPv4 only, as FortiOS 6.2 runs OSPFv3 in the default VRF alone.

### IS-IS leaks into level 1

Experimental: a FortiGate took the leak, but no IS-IS neighbor sent it a route to leak. It goes through an access list, which matches no prefix length.

## Firewall and NAT

### Address sets written elsewhere

An address set written `"external"` is a group of each family, whose members Circuit leaves alone.

- Whatever fills the group must keep at least one member: FortiOS 6.2.2 refuses an empty group. Put `none` back once the last address goes.
- Circuit makes a new group with `none`, the factory's address of 0.0.0.0/32 and ::/128, and a comment the plan knows it by.
- The plan also keeps the addresses that the members are.

### TCP MSS clamp

- Name the interface alone in the rule, in `if.in_interface`.
- Write a number of bytes, not `path_mtu`.
- Give all the clamps of one interface the same number.
- It lowers the MSS of each SYN and SYN-ACK that arrives on the interface, of both families. One that offers less stays as it is.

::: details How Circuit writes it

A clamp is the interface's `tcp-mss`.

:::

### CGNAT pools

A deterministic pool is refused: write a dynamic one. FortiOS 6.2 can't give each subscriber `port_set_size` ports from 1024.

::: details Why

- FortiOS 6.2's pool of `type fixed-port-range` gives each subscriber of a pool address an equal share of the ports from 5117 to 65532. It has no setting for the first port or the size of a share.
- Fortinet's algorithm also gives a port past a full share, so `circuit nat lookup` couldn't always find a port's subscriber.
- Fortinet's 7.0.1 CLI reference has `startport` and `port-per-user`.

:::

### NAT64 and DNS64

Experimental: a FG-3700D took the config, but no traffic crossed it.

- NAT64 is on for the whole VDOM, with one NAT64 prefix, a /96. DNS64 uses it too.
- Beside a `nat64` rule, `dns_server` needs `dns64`. The DNS server is DNS64 whenever NAT64 is on.
- Each rule is a NAT64 policy, which also lets its traffic through. FortiOS checks NAT64 traffic against NAT64 policies alone, so `validate` warns when the forward chain has rules.

### Flood limits

A FG-3700D logged, then dropped, ICMP past its limit. It took a SYN proxy and a quarantine, but no traffic showed what they do.

- Each rule of `firewall.flood_limits` needs one `in_interface`: 6.2.2 takes no `any` there.
- With hardware offload, `validate` warns. The NP6 chips don't offload a session a rule matches, so all of it runs on the CPU.

:::: details How Circuit writes it

Each rule is a DoS policy of each family. The anomalies a rule leaves out stay off.

| Key                             | FortiOS                                                  |
| ------------------------------- | -------------------------------------------------------- |
| `tcp_syn`                       | `tcp_syn_flood`                                          |
| `udp`                           | `udp_flood`                                              |
| `icmp`                          | `icmp_flood`                                             |
| `sctp`                          | `sctp_flood`                                             |
| `tcp_syn_from_source`           | `tcp_port_scan`                                          |
| `new_udp_sessions_from_source`  | `udp_scan`                                               |
| `new_icmp_sessions_from_source` | `icmp_sweep`                                             |
| `new_sctp_sessions_from_source` | `sctp_scan`                                              |
| The session limits              | `*_dst_session`, `*_src_session`; `ip_` for any protocol |
| `syn_proxy`                     | The `proxy` action                                       |
| `block_source_minutes`          | A quarantine of the attacker                             |

::::

### Malformed packets and CPU protection

Experimental: a FG-3700D took the protection engine with every limit at its largest, and one anomaly check at `drop`. It gave both back, but no flood came to show what they drop.

::: warning CPU protection can cut the firewall off
On a FG-3700D, limits of 10000 to 150000 packets per second made one of the four NP6 chips pass about one packet a second to the CPU, with no flood. New connections through its ports stalled, and the firewall's management lost up to 95% of its packets. The cause is unknown. Taking `cpu_protection` out of the config cleared it at once.
:::

- `firewall.malformed` and `system.cpu_protection` hold for every VDOM, as Circuit writes them on each NP6 chip.
- A `cpu_protection` limit takes 10000 to 4000000000 packets per second.
- A kind left out keeps the factory's limit: 5M packets per second for `tcp_syn`, `tcp`, and `udp`, and 1M for the rest.
- Without either key, the chips go back to the factory's settings.

::: details How Circuit writes it

Both are under `config system np6`. `cpu_protection` sets the host protection engine's limit for each kind written, then turns it on. `malformed` sets these anomaly checks to `drop`:

- the TCP flag checks but `tcp-syn-data`
- the land checks and the checksum checks
- `ipv6-saddr-err`, `ipv6-daddr-err`, `ipv6-optinvld`, and `ipv6-optendpid`
- the IPv4 options source route, record route, stream, and timestamp

The others stay as the factory set them. `ipv4-proto-err` and `ipv6-proto-err` mean a protocol the chip doesn't process, not a broken one.

:::

## IPsec

### Route-based tunnels

- In a VRF, the tunnel's interface, its addresses, and the routes through it are in the VRF. IKE and ESP leave from `local_address`, in the table that holds it.
- `remote_identity` is matched against each part of the subject of the peer's certificate, whole: `CN=branch-1` doesn't take `CN=branch-10`.

### Policy-based tunnels

- They run for IPv4 only: write a route-based tunnel for IPv6.
- The tunnel's policies come before those of `firewall.filter.forward`. They take the selectors' traffic whatever the forward chain says.
- Each local prefix needs an interface, as FortiOS 6.2 takes such a policy only with named ones. An interface counts when its network holds the prefix or lies inside it, or when a static route inside the prefix leaves through it.

::: details How Circuit writes it

A tunnel is a phase 1 without an interface, with a phase 2 and a firewall policy with `action ipsec` for each traffic selector. The policy sends the selector's traffic into the tunnel and lets the far end's in. Its `srcintf` is the interfaces above.

:::

### Remote access

Login with EAP is experimental: no RADIUS server was in reach of the test, so no client logged in with it.

- Accept the clients' traffic in `firewall.filter.forward`, by the pool's addresses. A client connects only once a firewall policy accepts traffic from the tunnel.
- Write one traffic selector. FortiOS narrows a client that asks for all its traffic to it.
- The name takes 15 characters at most, as it is the interface's name too.
- `dns` takes three servers at most.
- `vrf` on a RADIUS server is refused, as FortiOS 6.2 has no setting for it.
- `acct_port` is refused, as FortiOS 6.2 sometimes leaves it out of what it prints.

::: details How Circuit writes it

- A dial-up phase 1, `type dynamic` with `mode-cfg`, and a phase 2 for the traffic selector. Both have the remote access's name, in root.
- With certificates, the `user peer` of the CA takes the clients.
- With EAP, the RADIUS servers are one entry of the remote access's name, with an accounting server for each. They are in a user group of its name and `-users`.

:::

## Quality of service

FortiOS marks and sorts sessions, not packets, and a session takes one shaping policy. Circuit refuses:

| Refused                                                                     | Why                                                                                                         |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Marking or classes beside a `rate_limit`                                    | Each needs the session's one shaping policy.                                                                |
| Marking or a scheduler with `system.hardware_offload` or a `fast_path` rule | Offloaded traffic isn't shaped, and no offloaded session was seen marked.                                   |
| `pcp` in a marking rule                                                     | FortiOS 6.2 sets a PCP only in a firewall policy.                                                           |
| Classes by PCP, and trust in the PCP                                        | FortiOS 6.2 matches no PCP in a shaping policy.                                                             |
| `red`                                                                       | It needs the share of packets to drop at the upper threshold, `red-probability`. Circuit has no key for it. |
| [`rate_limit.per_prefix`](/guide/qos)                                       | A session started from outside would count against the far end, not the customer.                           |
| Policing with two rates (RFC 2698)                                          | FortiOS marks by the rate it measures, with no burst.                                                       |

To use marking or a scheduler, write `system.hardware_offload: false`. It turns offload off on each policy that accepts.

::: details More on these reasons

- Fortinet's 6.2.1 release notes list bug 469798: an egress shaping profile doesn't shape offloaded traffic.
- The per-IP shaper counts every packet of a session, both ways, against the address that started the session.
- A traffic shaper marks what passes above its `exceed-bandwidth` with `exceed-dscp`. That isn't RFC 2698's two buckets of tokens.

:::

### Marking

- The first rule that matches a session's first packet marks every packet of the session that goes the same way. The replies keep their DSCP.
- The rule also gives the session its class: the rule's `class`, or the class of the DSCP it sets.

::: details How Circuit writes it

Each rule is a shaping policy.

:::

### Classes and trust

- The first packet of a session decides its class, which every packet of the session takes, both ways.
- A class's DSCPs count only on the interfaces that trust the DSCP.
- The firewall's own traffic matches no shaping policy, so it takes `default_class`.
- FortiOS 6.2 takes 30 classes at most.

::: details How Circuit writes it

- A class is a traffic class, numbered from 2 in the order `qos.classes` lists them.
- Each DSCP a class lists is a shaping policy of each family, after the marking rules. Its `srcintf` is the interfaces that trust the DSCP.

:::

### Schedulers

- Write the scheduler's `rate`, and the `max` of each strict queue.
- A strict queue keeps its `max`, which must be a whole percent of the rate.
- A weighted queue keeps its share of what the strict queues leave, rounded down to a whole percent.
- Fortinet's handbook lends what the queues leave unused by priority, and at one priority by what each queue keeps.
- `depth_packets` takes 5 to 10000 packets, and is 1000 when left out.
- An interface without `scheduler` sends one queue, first in first out.

::: details How Circuit writes it

A scheduler is a shaping profile of its name that queues, and its `rate` is the interface's `outbandwidth`. A strict queue is priority `top`, and a weighted queue is priority `low`. A queue's depth is its shaping entry's `limit`.

:::

## Services

### DHCP server for a relay's clients

- Write the server on the interface the requests come in on, with the network behind the relay.
- `relay` must be inside `network`. FortiOS 6.2 answers from the server whose network holds the relay's address, `giaddr`.
- Every relay in `network` is answered alike. The setting for one relay's address, `relay-agent`, comes in 7.4.
- A client on that interface itself gets no address from such a server.

### Option 82

Experimental: a FG-3700D took the setting both ways, and each change and removal left an empty plan. But no request was relayed.

- A FortiGate relay adds Option 82 unless told not to. Without `relay_agent_information`, Circuit turns it off.
- Fortinet's documentation doesn't say what the circuit ID holds.

::: details How Circuit writes it

The setting is `dhcp-relay-agent-option` on the interface.

:::

## Users and management

### Roles

`read-only` and `operator` were tried on a FG-3700D on 6.2.2, by administrators of each logged in over SSH.

| May a user                                 | `read-only`                           | `operator`                            |
| ------------------------------------------ | ------------------------------------- | ------------------------------------- |
| Read the administrators                    | Yes, but not those with `super_admin` | Yes, but not those with `super_admin` |
| Change administrators, or its own password | No                                    | No                                    |
| Back up or restore the configuration       | No                                    | No                                    |
| Clear sessions                             | No                                    | No                                    |
| Reboot                                     | No                                    | Yes                                   |

FortiOS 6.2 can't hold back the rest:

| What it can't hold back                                          | Who       |
| ---------------------------------------------------------------- | --------- |
| Seeing each secret of what they read, as `ENC` and a value       | Both      |
| Opening SSH and Telnet to other hosts                            | Both      |
| Capturing traffic with `diagnose sniffer packet`                 | Operators |
| `execute shutdown`, `erase-disk`, and `disconnect-admin-session` | Operators |

::: warning The secrets are weakly protected

With `private-data-encryption` off, the factory setting, the values are encrypted with a key built into FortiOS, says Fortinet's advisory FG-IR-19-007.

:::

::: details How Circuit writes it, and why 6.2 can't do more

- Circuit writes the profiles `circuit-read-only` and `circuit-operator`.
- In multi-VDOM mode each profile has `scope global`, so it reaches the whole device. A profile of one VDOM reaches neither the global settings nor the management VDOM, and its users can't log in through it.
- In single-VDOM mode a profile has no scope, which was not tried on a device.
- 6.2 has no permission for `execute ssh` and `execute telnet`: `set system-execute-ssh` is `command parse error`. Fortinet's 7.2.1 adds one.
- The sniffer comes with changing the firewall's settings (`fwgrp`). Splitting `fwgrp` into its parts stops the sniffer, but also changes to IP pools, shapers, and traffic classes.
- 6.2 has no permission for `diagnose`: `set system-diagnostics` is `command parse error`. Fortinet's 6.4.0 adds one.
- Reboot comes with the system settings (`cfg` of `sysgrp`), and with it the three commands in the table.

:::

### Services in a VRF

- A management service answers on the interfaces of its VRF, or of the main table when it has no VRF. SSH answered in a VRF of a test VDOM.
- Traps, NTP, DNS, syslog, and RADIUS can't leave through a VRF. FortiOS 6.2 gives them a source address only, and Fortinet's 7.6.1 CLI reference adds `vrf-select` to each.
- A RADIUS request from an address in a VRF still left by the main table's route.

::: details How Circuit writes it

Each interface's `allowaccess` lists the services of its VRF.

:::

### Revoked certificates

- The FortiGate fetches the `crl_url` of a CA as soon as the plan adds it. Fortinet documents a new fetch once the list expires, at the next update it gives.
- In multi-VDOM mode the list comes by root's routes, not the management VDOM's, as the certificates are root's.
- OCSP (RFC 6960) is not built. No FortiGate in CI could try it.

::: details How Circuit writes it

The list is an entry of `vpn certificate crl`, named as the CA is.

:::

## Monitoring

### SNMP in a VRF

Experimental: no SNMP manager was in reach of the test. SNMP answers on the interfaces of its VRF, as [a management service](#services-in-a-vrf) does, and its traps can't leave through a VRF.
