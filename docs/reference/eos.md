---
description: How Circuit builds each feature on an Arista EOS switch, with the limits, the rejected settings, and the tests.
---

# EOS

Circuit configures switches with Arista EOS 4.29. We tested it on a DCS-7060CX-32S with EOS 4.29.7M. Write `platform: "eos"`. The [feature matrix](/reference/platforms#feature-matrix) shows all the features.

<DevicePanel platform="eos" model="DCS-7060CX-32S" />

## Before the first apply

- **An apply replaces the full configuration.** The switch then runs only the config. The plan shows the lines that are different.
- **Circuit removes the user `admin`** if the config has no user `admin`. EOS comes with a user `admin` that has no password.
- **The user of `connection.user` must have the role `admin`.** Circuit reads the full configuration, and only an admin can see it.
- **The routing model must be multi-agent.** If it is not, an apply stops. Do these steps manually, then apply again:
    1. Configure `service routing protocols model multi-agent`.
    2. Run `write memory`.
    3. Reload the switch.
- **A secret with a `?` or a line break stops the apply**, because the CLI changes such a secret. A space in an SNMP community, in a TACACS+ or RADIUS key, or in a transceiver license also stops it. The password of a user can contain all of these characters.
- **Write the license for unsupported transceivers in the config.** Without it, an apply removes a license that a person set manually, and the links of those optics go down. Refer to [Optics of other vendors](#optics-of-other-vendors).
- **Circuit cannot change the enable password.** Circuit uses `management.privilege_password` to reply to `enable`. Set the new password on the switch manually, then write the same password in the config.
- **Version check.** `diff` and `apply` stop if the switch does not run EOS 4.29.
- **The symbol ✅ shows that the switch accepted the config and printed it back without changes.** In the tests, no LACP, VRRP, BGP, OSPF, IS-IS, or BFD session ran with a neighbor.

::: details How Circuit applies a config

1. Circuit opens a configuration session that starts from the factory default, and enters the full config in this session.
2. EOS checks each line. If EOS rejects a line, Circuit discards the session.
3. `commit timer` commits the session.
4. Circuit logs in again to confirm the commit, and saves the config. Without that login, EOS rolls the session back after `--rollback` minutes.

Circuit sends the password of a user to the switch as its SHA-512 crypt hash.

:::

## Interfaces

- A 100G port runs at 100G or 40G, and a 10G port runs at 10G or 1G. Circuit does not divide a port.
- A switched port or LAG does not accept `mtu`, because EOS has only an IP MTU.
- An `ingress_acl` goes on a port, not on a LAG. Its rules do not accept `rate`, and cannot match a VLAN.
- A GRE tunnel is for IPv4 only. OSPF and IS-IS on a GRE tunnel need `--experimental`, because we tested only that the switch accepts the commands. A config cannot have a GRE tunnel and a VXLAN segment.

### Optics of other vendors

EOS disables an optic that Arista does not support, and logs `TRANSCEIVER-3-DISABLED` with `not qualified`. To use such optics, get a license from your Arista account team. Then write its two values in the config:

```ts
system: {
    unsupported_transceivers: { licensee: secret("ARISTA_TRANSCEIVER_LICENSEE"), key: secret("ARISTA_TRANSCEIVER_KEY") },
},
```

- The licensee and the key must be exactly as Arista gave them. The licensee is one word.
- Circuit does not show the two values, and does not compare them with the switch. It compares only if the switch has a license. After you change a value, run `circuit apply <device> --secrets`.
- After the switch has the license, remove each optic that the switch disabled, and insert it again. We tested only this procedure. It is not known if the switch enables an optic that stays in its port, or if a reload enables it.

## Switching

### Spanning tree

If a port switches, write `switching.stp`. Without it, Circuit disables spanning tree with `spanning-tree mode none`, and a loop between switches can stop the network. We did not test this on a switch, thus Circuit needs `--experimental`. `stp: {}` keeps MSTP, the default of EOS. `stp: { mode: "rstp" }` runs RSTP. Circuit rejects `mode: "stp"`. Write `rstp`, which also works with an STP switch.

### Not available

Circuit rejects `dhcp_snooping`, `arp_inspection`, `ra_guard`, and `bound_to`.

## Routing

### BGP

| Rejected                                                       | Cause, or alternative                                                  |
| -------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `role`                                                         | EOS has no BGP roles (RFC 9234)                                        |
| Only one of `keepalive` and `hold_time`                        | EOS sets the two timers in one line. Write each of them                |
| IPv4 and IPv6 routes on one session                            | Write a session for each family                                        |
| `bfd` on a multihop session                                    | Not available in Circuit                                               |
| `max_prefixes.restart_after`                                   | EOS keeps the session closed until `clear ip bgp`                      |
| `originated_prefixes` or `aggregates` with a session in a VRF  | Not available in Circuit                                               |
| `routing_table`                                                | EOS routes in VRFs, not in tables. Write `vrf`                         |
| `false` on a neighbor for a flag that its group sets to `true` | Not available in Circuit. Write the flag on the neighbors that need it |

### EVPN over VXLAN

- All segments have the same `local_address` and the same UDP port.
- `local_address` is the first IPv4 address of a loopback.
- Circuit rejects a point-to-point VXLAN tunnel, because VXLAN on EOS only bridges the frames of a VLAN.

## Firewall and NAT

- Circuit builds only `firewall.filter.input`. To filter routed traffic, write an `ingress_acl` on each routed port.
- The rules are stateless. They do not accept `connection_state`, `fast_path`, or an interface. Write `drop`, not `reject`.
- A TCP MSS clamp needs `out_interface`. An interface accepts one clamp for each family.
- Circuit rejects `flood_limits`, `malformed`, `untracked`, `conntrack_helpers`, and `"external"` address sets.

NAT and NAT64 are not available in Circuit on this platform. Arista documents NAT for the 7150, the R series, and the 7050X3, not for the 7060X.

## IPsec

Circuit does not build IPsec on this platform. Arista has IPsec on its R series, not on the 7060X.

## Quality of service

### Classes

- A device accepts a maximum of 8 classes, because a port has 8 queues.
- `default_class` uses traffic class 0. The other classes use the numbers from 1, in the sequence of `qos.classes`.
- Circuit writes only the entries of the DSCP and CoS maps that are different from the defaults of the switch.

### Trust

- Write `["dscp"]` or `["pcp"]`. EOS trusts only one of them on a port, thus Circuit rejects `["dscp", "pcp"]`.
- Write it on ports and LAGs. A VLAN interface does not accept a trust setting, thus write it on the ports of the VLAN.
- If a packet without a DSCP comes in on a port that trusts the DSCP, it goes to the default class.
- Do not put all the DSCPs or all the PCPs in other classes. The default class needs a minimum of one of them.

::: details How Circuit writes it

- A port or LAG gets `qos trust dscp`, `qos trust cos` for the PCP, or `no qos trust`.
- If a port trusts the DSCP, it sorts a packet without a DSCP by the DSCP of the port. An untrusted port sorts all packets by the PCP of the port. Circuit sets the DSCP and the PCP of the port to the lowest code point of the default class.
- `no qos rewrite cos` keeps the initial PCP of a packet.

:::

### Schedulers

- A scheduler accepts one strict queue, which stays above the weighted queues. Write its class last in `qos.classes`.
- Weighted queues get `bandwidth percent`.
- Circuit rejects `depth_packets`, because EOS limits a queue in segments of the buffer, not in packets.
- Circuit rejects `red`, because `random-detect` on EOS marks ECN and does not drop packets before the queue is full.
- Without `scheduler`, a port keeps the default queues of the switch. All those queues have strict priority. Thus a class with a higher position in the map of the switch goes first.

### Marking

Circuit rejects marking. A DCS-7060CX-32S accepted a marking policy, but could not program it in hardware. Its TCAM profile has no space for an input policy that matches packets. Circuit does not change the TCAM profile.

### Rate limits

- `rate_limit.input` needs a burst, `bc`. Write this limit on ports and LAGs, not on a VLAN interface.
- `rate_limit.output` accepts one rate without a burst. Do not write this limit on a port that has a scheduler with a `rate`. Each of them sets the shape rate of the port.
- Circuit rejects `rate_limit.per_prefix`. Write a `rate_limit` on the interface of each customer.

### Policing with two rates

- EOS is the only platform on which Circuit builds policing with two rates. Write it in `rate_limit.input`.
- The one class of an input policy gets `police rate` with its burst, `action set dscp`, and the second rate with its burst.
- A DCS-7060CX-32S programmed this policy in hardware, but no traffic went through it.

## Services

### DHCP servers

- A server accepts a maximum of two DNS servers, and a lease that is an integer number of minutes.
- Circuit builds no DHCP server or relay in a VRF or on a GRE tunnel. An interface cannot have a server and a relay.
- Circuit rejects `prefix_delegation`.

### DHCP server for a relay's clients

Circuit rejects `relay`, because the EOS manual gives no method to give addresses to the clients behind a relay.

### Option 82 on a DHCP relay

- Give all relays the same `relay_agent_information`. EOS has one setting, `ip dhcp relay information option`. Thus all relays add Option 82, or no relay adds it.
- A DCS-7060CX-32S accepted this setting, and the next plan was empty. No request went through the relay. Thus we do not know which data the relay adds.

## Users and management

- EOS has no web interface. For the API, write `management.api` or `management.api_tls`, not `http` or `https`. The API does not accept an `allow` list.
- A user can have a maximum of two SSH keys, and no `description`.

### Roles

`admin` is the EOS role `network-admin` at privilege 15. For the other roles, Circuit writes its roles to the switch when a user or `aaa.remote_role` uses one:

| `role`      | EOS role            | Permitted                                                                                  | Not permitted                                                |
| ----------- | ------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| `read-only` | `circuit-read-only` | `show` with filters that only print, `show running-config sanitized`, ping, and traceroute | Read all other configuration, or a secret                    |
| `operator`  | `circuit-operator`  | The same, and configure, save, and reload                                                  | Change a user, a role, an AAA server, or the enable password |

- In configuration mode, an operator also cannot run `do` or `show`, or change `daemon`, `event-handler`, `schedule`, or `alias`.
- The switch accepted the two roles, but no user with these roles logged in during the tests.
- With these roles, Circuit also writes `aaa authorization commands all default local` and `aaa authorization serial-console`. EOS enforces no role without the first line. EOS enforces no role on the console without the second line.

::: details Problems of the built-in `network-operator`

- It runs all EXEC commands, also `reload` and `clear`.
- `show running-config` shows it the password hashes and the SNMP community.
- Without the two `aaa authorization` lines, a `network-operator` user on a DCS-7060CX-32S could run `enable` and `configure`.

:::

## Monitoring

- Give all syslog collectors the same `level`, and all probes the same `interval`. EOS has one setting for each.
- `monitoring.flow_export` sends sFlow only.
- SNMP replies on UDP port 161 only.
