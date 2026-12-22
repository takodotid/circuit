---
description: Every rule in Circuit has the same shape, if this then that, for route policies, firewall filters, NAT, and ACLs.
---

# Rules

Every rule has the same shape: **if** this, **then** that. A rule with no `if` applies to everything. Most rules can also have a `description`.

| Kind                          | Example                                                                    | `then`                                |
| ----------------------------- | -------------------------------------------------------------------------- | ------------------------------------- |
| Firewall                      | `{ if: { protocol: "icmp" }, then: "accept" }`                             | `accept`, `drop`, `reject`            |
| NAT                           | `{ if: { src: "...", out_interface_set: "uplinks" }, then: "masquerade" }` | `masquerade`, `snat`, `dnat`, `nat64` |
| Switch ACL                    | `{ if: { vlan: "...", src: "..." }, then: "drop" }`                        | `accept`, `drop`                      |
| Route policy                  | `{ if: { prefix_set: "ours" }, then: "reject" }`                           | `accept`, `reject`                    |
| [Marking](#marking)           | `{ if: { dscp: "af11" }, then: { dscp: "cs1" } }`                          | A DSCP, a PCP, a class, or several    |
| [Flood limits](#flood-limits) | `{ if: { dst: "..." }, limits: { udp: { pps: 20000, then: "drop" } } }`    | `log` or `drop`, for each limit       |
| Policy routing                | `{ match: { src: "..." }, routing_table: "..." }`                          | None: it uses that routing table      |

- **Firewall:** with `fast_path: true`, the rest of an accepted flow skips the rules.
- **NAT:** `snat` and `dnat` need a `to_address`, and can have a `to_port`. A source `snat` can take a [pool](#shared-addresses) instead. For `nat64`, see [NAT64 and DNS64](#nat64-and-dns64).
- **Switch ACL:** a `rate` drops accepted traffic over that rate.

### More route policy rules

A `then` ends the policy for that route. These rules have none, so the policy goes on:

| Rule                                        | What it does                                                                      |
| ------------------------------------------- | --------------------------------------------------------------------------------- |
| `{ if: { ... }, set: { local_pref: 200 } }` | Changes the route, and goes to the next rule.                                     |
| `{ call: "common-import" }`                 | Runs another policy. If that policy accepts or rejects the route, it stops there. |
| `{ communities: "import" }`                 | Runs your [community scheme](/guide/communities)'s rules.                         |

## Rule order

In these lists, the first rule runs first:

- each firewall chain's `rules`
- `firewall.nat.source` and `firewall.nat.destination`
- each route policy, and `routing.policy_routing`
- each switch ACL
- `qos.marking`
- `firewall.flood_limits`

Rules have no line numbers: the order of the list is the order on the device. You write each list in one place, and [`merge`](/guide/parts) brings in rules from other files.

In other lists the order doesn't matter, except in DNS and NTP `servers`, which go in order of preference.

## Protocols

A firewall, NAT, marking, or ACL rule's `protocol` is one of these:

- **A name:** `tcp`, `udp`, `icmp`, `gre`, `esp`, `ah`, `ospf`, or `vrrp`. In an IPv6 rule, `icmp` is ICMPv6.
- **A number** from the IANA list, 0 to 255, for any other protocol: `41` for IPv6 in IPv4, or `132` for SCTP.

A protocol with a name takes its name: `validate` refuses `6` and says to write `tcp`. Ports go with `tcp` and `udp` only. [Platforms](/reference/platforms#firewall-and-services) lists where a number works.

## Shortcuts

| Shortcut           | What it does                                                                                               |
| ------------------ | ---------------------------------------------------------------------------------------------------------- |
| A list in a match  | `src: ["a", "b"]` matches either one. Circuit writes one rule per value.                                   |
| Interface sets     | Write `firewall.interface_sets.uplinks: ["25g-1", "25g-2"]`, then `in_interface_set: "uplinks"` in a rule. |
| `bgpNeighbors()`   | An address set with every BGP neighbor of the device. It changes when you add a neighbor.                  |
| `management.allow` | A list of prefixes, or the name of an address set.                                                         |
| `"external"`       | An address set whose members something else writes, such as a DDoS detector.                               |
| `presets`          | Ready-made rules and values from public standards, to use whole or pick from.                              |

**Lists** work in these fields:

| Rule             | Fields that take a list                       |
| ---------------- | --------------------------------------------- |
| Firewall and NAT | `src`, `dst`, `in_interface`, `out_interface` |
| Marking          | The same, and `dscp`                          |
| Switch ACL       | `vlan`, `src`, `dst`                          |

**Interface sets** can grow: a part can add interfaces to one, and a PPPoE server's `interface_set` adds each subscriber's session while it is up.

**External sets** are written `address_sets: { "ddos-targets": "external" }`. Circuit makes the set empty, and rules may name it. `diff` and `apply` leave its members alone.

**Presets** include `presets.bgp_sanity` (RFC 7454, plus RPKI invalid) and `presets.rfc1918`.

## Shared addresses

A source `snat` with `to_pool` shares a pool of public addresses among subscribers, as carrier-grade NAT (CGNAT) does. Each subscriber leaves as one pool address, with blocks of `port_set_size` TCP and UDP ports.

`port_allocation` says how a subscriber gets its ports:

|                         | `deterministic`                       | `dynamic`                                      |
| ----------------------- | ------------------------------------- | ---------------------------------------------- |
| A subscriber's ports    | One block, always the same            | Blocks as it needs them, up to a limit you set |
| Use of the ports        | Each block is kept for one subscriber | Better: a block goes back when it is not used  |
| Who had a port that day | The config tells                      | Only the device's log tells                    |
| Built on                | RouterOS                              | FortiOS                                        |

`circuit validate` checks that the blocks fit, and says what to change when they don't. For each platform's limits, see [Platforms](/reference/platforms#firewall-and-services).

### Deterministic pools

Circuit works out each subscriber's pool address and ports from its own address (RFC 7422). So the address and port in an abuse report name one subscriber, and Circuit writes no log of each translation.

<<< @/../examples/edge-router/sites/pop-1/edge-01.ts#cgnat

To find the subscriber, run `circuit nat lookup 198.51.100.7 40000`.

::: warning Look up a past report in the config of that day
The command reads the project and asks no device. Check out the commit of that day first, found with `git log --until=<date>`.
:::

On RouterOS, each subscriber takes two firewall rules. `validate` warns about a pool of more subscribers than a /20, the largest tested.

### Dynamic pools

The device gives a subscriber a block when it needs one, and takes it back once the block's last connection ends.

<<< @/../examples/backbone/sites/south/core-02.ts#cgnat-dynamic

| Field                      | What it sets                                                                                   |
| -------------------------- | ---------------------------------------------------------------------------------------------- |
| `port_sets_per_subscriber` | The most blocks one subscriber holds at once                                                   |
| `port_set_timeout`         | The seconds a subscriber keeps a block no connection uses. The device's own time when left out |

A subscriber that connects again within `port_set_timeout` leaves from the same address and ports, with no new log line.

::: warning Send the log to a collector
Only the device knows who had a block. It logs each one it gives and takes back, with the subscriber, the pool address, and the ports. Add a collector in `monitoring.syslog`. FortiOS writes this log at notice, and `validate` warns when no collector takes notice.
:::

## NAT64 and DNS64

Hosts with IPv6 alone reach IPv4 servers with two parts:

- **NAT64** (RFC 6146) translates the packets: a source rule with `then: "nat64"`. Its `if.dst` is the NAT64 prefix, where each address holds an IPv4 address (RFC 6052), the last 32 bits after a /96.
- **DNS64** (RFC 6147) gives hosts those addresses: `services.dns64`. When a name has IPv4 addresses alone, the device's DNS server answers with each one embedded in `prefix`. A name with IPv6 addresses gets those, so traffic to it stays IPv6.

```ts
firewall: {
    nat: {
        source: [
            {
                description: "IPv6-only subscribers to IPv4",
                if: { src: "2001:db8:1000::/36", dst: "64:ff9b::/96", out_interface: "uplink" },
                then: "nat64",
                to_pool: "198.51.100.0/26",
                port_allocation: "dynamic",
                port_set_size: 512,
                port_sets_per_subscriber: 4,
            },
        ],
    },
},
services: { dns_server: true, dns64: { prefix: "64:ff9b::/96" } },
```

The packets leave from `to_address`, or from a `to_pool` that hands out blocks of ports, as a [dynamic pool](#dynamic-pools) does.

The prefix is the well-known `64:ff9b::/96`, or one of your own:

- The well-known prefix stands for public IPv4 addresses only. To reach private ones, such as RFC 1918 addresses, use a prefix of your own.
- `circuit validate` takes a /32, /40, /48, /56, /64, or /96, with bits 64 to 71 zero (RFC 6052).

FortiOS builds NAT64 and DNS64 behind `--experimental`, and the other platforms refuse them: see [Platforms](/reference/platforms).

## Marking

`qos.marking` marks the packets a device routes with a DSCP (RFC 2474), so the routers after it can tell voice from backups. The first rule that matches marks the packet, and a packet that no rule matches keeps its DSCP.

<<< @/../examples/edge-router/sites/pop-1/edge-01.ts#marking

A rule matches as a firewall rule does, without the connection's state or TCP flags. It can also match the `dscp` a packet arrives with. `then` takes one of these, or several:

| `then`  | What it sets                                                                                                   |
| ------- | -------------------------------------------------------------------------------------------------------------- |
| `dscp`  | The DSCP the packet leaves with, by its IANA name, such as `ef`, `af41`, `cs6`, or `le`                        |
| `pcp`   | The priority in the VLAN tag it leaves with, 0 to 7 (IEEE 802.1Q). A packet that leaves without a tag has none |
| `class` | The class whose queue it takes on this device. See [Quality of service](/guide/qos#classes)                    |

RFC 4594 says which DSCP each kind of traffic takes.

RouterOS marks all three. FortiOS marks the DSCP and the class, for each session. VRP and Junos mark the DSCP and the class, as experiments: see [Platforms](/reference/platforms).

## Flood limits

`firewall.flood_limits` limits what one address sends or receives, before any filter rule sees the traffic. Traffic takes the first rule whose `if` it matches, and each limit of that rule counts every address on its own: what one destination gets, or what one source sends.

<<< @/../examples/backbone/sites/south/core-02.ts#flood-limits

| Limit                                                                         | Counts, for each address                 | Unit         |
| ----------------------------------------------------------------------------- | ---------------------------------------- | ------------ |
| `tcp_syn`, `udp`, `icmp`, `sctp`                                              | packets to one destination               | `pps`        |
| `tcp_syn_from_source`                                                         | TCP SYN packets from one source          | `pps`        |
| `new_udp_sessions_from_source`, and the same with `icmp` or `sctp`            | new sessions from one source             | `per_second` |
| `sessions_to_destination`, or with `tcp_`, `udp_`, `icmp_`, `sctp_` before it | sessions open at once to one destination | `max`        |
| `sessions_from_source`, or with the same words before it                      | sessions open at once from one source    | `max`        |

`then` says what happens to the traffic past a limit. The device logs it either way.

| `then`        | What it does                                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `"log"`       | Lets it through. Start here, to see how much a busy address really gets.                                                       |
| `"drop"`      | Drops it. `block_source_minutes` also drops everything from the source for that long.                                          |
| `"syn_proxy"` | For `tcp_syn` only: the device answers each SYN itself, and lets a connection through once its handshake completes (RFC 4987). |

::: warning A source address may be forged
So don't use `block_source_minutes` against floods toward you.
:::

FortiOS builds flood limits, and the other platforms refuse them: see [Platforms](/reference/platforms).
