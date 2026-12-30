---
description: What to know before you run Circuit on an Arista EOS switch, and how each feature is built, limited, and tested there.
---

# EOS

Arista EOS 4.29, tested on a DCS-7060CX-32S with EOS 4.29.7M. Write `platform: "eos"`. The [feature matrix](/reference/platforms#feature-matrix) lists every feature.

## Before the first apply

- **An apply replaces the whole configuration.** The switch then runs exactly the config. The plan shows the lines that differ.
- **The user `admin` goes** when the config has no user `admin`. EOS comes with one that has no password.
- **The routing model must be multi-agent.** An apply stops on a switch that runs another one, until you reload the switch.
- **A secret with a `?` or a line break stops the apply**, as the CLI would change it. A user's password may hold one.
- **Version check.** `diff` and `apply` stop when the switch doesn't run EOS 4.29.
- **An apply over SSH is not tested on a device yet.** `diff` and `exec` are. Applies were tested through the serial console.
- **A ✅ means the switch took the config and printed it back unchanged.** No LACP, VRRP, BGP, OSPF, IS-IS, or BFD session has run against a neighbor yet.

::: details How Circuit applies a config

1. Circuit opens a configuration session that starts from the factory default, and types the whole config into it.
2. EOS checks each line as it takes it. Circuit drops the session at the first refusal.
3. `commit timer` commits the session.
4. A new login confirms it, and Circuit saves it. Without that, EOS rolls it back after `--rollback` minutes.

A user's password goes to the switch as its SHA-512 crypt hash.

:::

## Switching

### Spanning tree

Write `switching.stp` when a port switches. Without it spanning tree is off, which Circuit doesn't build here. `stp: {}` keeps EOS's own MSTP, and `stp: { mode: "rstp" }` runs RSTP.

## Firewall and NAT

NAT and NAT64 are not built here. Arista documents NAT for the 7150, the R series, and the 7050X3, not the 7060X.

## IPsec

Not on this platform: Arista runs IPsec on its R series, not on the 7060X.

## Quality of service

### Classes

- A device takes 8 classes at most, as a port has 8 queues.
- `default_class` takes traffic class 0. The other classes take 1 and on, in the order `qos.classes` lists them.
- Circuit writes only the entries of the DSCP and CoS maps that differ from the switch's own.

### Trust

- Write `["dscp"]` or `["pcp"]`. EOS trusts one of them on a port, so it refuses `["dscp", "pcp"]`.
- Write it on ports and LAGs. A VLAN interface takes no trust: write it on the VLAN's ports.
- A packet that arrives without a DSCP on a port that trusts the DSCP takes the default class.

::: details How Circuit writes it

- A port or LAG takes `qos trust dscp`, `qos trust cos` for the PCP, or else `no qos trust`.
- A port that trusts the DSCP sorts a packet without one by the port's own DSCP. An untrusted port sorts every packet by its own PCP. Circuit sets each to the lowest code point of the default class.
- `no qos rewrite cos` keeps the PCP a packet arrived with.

:::

### Schedulers

- A scheduler takes one strict queue, which stays above the weighted ones. Write its class last in `qos.classes`.
- Weighted queues take `bandwidth percent`.
- `depth_packets` is refused: EOS limits a queue in segments of the buffer, not packets.
- `red` is refused: EOS's `random-detect` marks ECN and drops nothing early.
- Without `scheduler`, a port keeps the switch's own queues. Every queue is strict priority, so a class the switch's map puts higher goes first.

### Marking

Refused. A DCS-7060CX-32S took a marking policy but couldn't program it: its TCAM profile has no room for an input policy that matches packets. Circuit doesn't change the TCAM profile yet.

### Policing with two rates

- EOS is the only platform that builds it, for `rate_limit.input`.
- The one class of an input policy takes `police rate` with its burst, `action set dscp`, and the second rate with its burst.
- A DCS-7060CX-32S programmed it, but no traffic crossed it.

## Services

### DHCP server for a relay's clients

`relay` is refused: EOS's manual names no way to serve the clients behind a relay.

### Option 82 on a DHCP relay

- Give every relay the same `relay_agent_information`. EOS has one setting, `ip dhcp relay information option`, so all relays add Option 82 or none does.
- A DCS-7060CX-32S took it, and the plan after it was empty. No request relayed through it has shown what it adds.

## Users and management

### Roles

`admin` is the EOS role `network-admin` at privilege 15. For the others, Circuit writes roles of its own once a user or `aaa.remote_role` takes one:

| `role`      | EOS role            | May do                                                                                     | May not                                                      |
| ----------- | ------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| `read-only` | `circuit-read-only` | `show` with filters that only print, `show running-config sanitized`, ping, and traceroute | See any other configuration or a secret                      |
| `operator`  | `circuit-operator`  | The same, and configure, save, and reload                                                  | Change a user, a role, an AAA server, or the enable password |

- The switch took both roles, but no user of either has logged in yet.
- With these roles, Circuit also writes `aaa authorization commands all default local` and `aaa authorization serial-console`. EOS enforces no role without the first, and none on the console without the second.

::: details Why not the built-in `network-operator`

- It runs every EXEC command, `reload` and `clear` among them.
- `show running-config` shows it the password hashes and the SNMP community.
- Without the two `aaa authorization` lines, a `network-operator` user on a DCS-7060CX-32S ran `enable` and `configure`.

:::
