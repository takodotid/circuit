---
description: All rules in Circuit have one structure, if this then that, for route policies, firewall filters, NAT, and ACLs.
---

# Rules

Almost all rules in Circuit have the same structure: **if** a condition is true, **then** the device does an action. If a rule has no `if`, it applies to all traffic or to all routes. Most rules can also have a `description`.

| Type                          | Example                                                                    | `then`                                           |
| ----------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------ |
| Firewall                      | `{ if: { protocol: "icmp" }, then: "accept" }`                             | `accept`, `drop`, `reject`                       |
| NAT                           | `{ if: { src: "...", out_interface_set: "uplinks" }, then: "masquerade" }` | `masquerade`, `snat`, `dnat`, `nat64`            |
| Switch ACL                    | `{ if: { vlan: "...", src: "..." }, then: "drop" }`                        | `accept`, `drop`                                 |
| Route policy                  | `{ if: { prefix_set: "ours" }, then: "reject" }`                           | `accept`, `reject`                               |
| [Marking](#marking)           | `{ if: { dscp: "af11" }, then: { dscp: "cs1" } }`                          | A DSCP, a PCP, a class, or more than one of them |
| [Flood limits](#flood-limits) | `{ if: { dst: "..." }, limits: { udp: { pps: 20000, then: "drop" } } }`    | `log` or `drop`, for each limit                  |
| Policy routing                | `{ match: { src: "..." }, routing_table: "..." }`                          | No `then`. The rule selects the routing table.   |
| TCP MSS                       | `{ if: { out_interface: "..." }, mss: "path_mtu" }`                        | No `then`. The rule writes the `mss`.            |

- **Firewall:** The chains are `input` (to the device), `forward` (through the device), and `output` (from the device). If no rule matches a packet, the device uses the `default_action` of the chain. If the chain has no `default_action`, the device accepts the packet. If you write `fast_path: true`, only the first packets of an accepted flow go through the rules.
- **NAT:** `snat` and `dnat` need a `to_address`, and can have a `to_port`. A source `snat` can use a [pool](#shared-addresses) and not a `to_address`. For `nat64`, refer to [NAT64 and DNS64](#nat64-and-dns64).
- **Switch ACL:** If an accept rule has a `rate`, the device drops the traffic above that rate.
- **Route policy:** If no rule accepts a route, the device rejects the route.
- **Policy routing:** If the routing table has no route for a packet, the device drops the packet. If you write `fallback: "main"`, the device uses the main routing table for that packet.

### More route policy rules

A `then` ends the policy for a route. The rules in this table have no `then`, thus the policy continues with the next rule:

| Rule                                        | Function                                                                                    |
| ------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `{ if: { ... }, set: { local_pref: 200 } }` | Changes the route.                                                                          |
| `{ call: "common-import" }`                 | Runs a different policy. If that policy accepts or rejects the route, the two policies end. |
| `{ communities: "import" }`                 | Runs the rules of your [community scheme](/guide/communities).                              |

A route policy rule can match the fields in `if`, and change the fields in `set`:

| Part  | Fields                                                                                                                                                            |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `if`  | `family`, `prefix`, `prefix_set`, `prefix_length`, `as_path_length`, `as_path_contains`, `first_as`, `origin_as`, `rpki`, `standard_community`, `large_community` |
| `set` | `local_pref`, `med`, `prepend`, `standard_communities`, `large_communities`, `next_hop`, `preferred_source`, `blackhole`                                          |

- `prefix` matches only the exact prefix. `prefix_set` matches each prefix in the set, and also the longer prefixes in it.
- `standard_communities` and `large_communities` replace the communities of the route. To add or remove communities, write `add_` or `remove_` before the name, such as `add_large_communities`.

## Rule sequence {#rule-order}

These lists are **rule lists**. The device uses the rules of a rule list in sequence, from the first rule to the last rule:

- the `rules` of each firewall chain
- `firewall.nat.source` and `firewall.nat.destination`
- each route policy
- `routing.policy_routing`
- each switch ACL
- `qos.marking`
- `firewall.flood_limits`

Rules have no line numbers, because the sequence in the list is the sequence on the device. Write each rule list in one position. If you want to add rules from a different file, use [`merge`](/guide/parts).

In most other lists, the sequence has no effect. However, the sequence is important in these lists:

- the servers for DNS, NTP, TACACS+, RADIUS, and DHCP relay, where the first server is the preferred server
- the routers in the `explicit_path` of an RSVP-TE tunnel
- the `secondary_paths` of an RSVP-TE tunnel

## Protocols

The `protocol` of a firewall, NAT, marking, flood limit, or ACL rule is a name or a number:

- **A name** is `tcp`, `udp`, `icmp`, `gre`, `esp`, `ah`, `ospf`, or `vrrp`. In an IPv6 rule, `icmp` is ICMPv6.
- **A number** is the IANA number of a different protocol, from 0 to 255. For example, `41` is IPv6 in IPv4, and `132` is SCTP.

If a protocol has a name in this list, you must write the name. For example, `circuit validate` rejects `6` and tells you to write `tcp`. A rule can match ports only if its protocol is `tcp` or `udp`. For the platforms that accept a number, refer to [Platforms](/reference/platforms#firewall-and-services).

## Shortcuts

| Name               | Function                                                                                                                                            |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| A list in a match  | `src: ["a", "b"]` matches `a` or `b`. Circuit writes one rule for each value.                                                                       |
| Interface sets     | A name for a group of interfaces. If you write `firewall.interface_sets.uplinks: ["sfp-1", "sfp-2"]`, a rule can use `in_interface_set: "uplinks"`. |
| `bgpNeighbors()`   | An address set with the address of each BGP neighbor of the device. When you add a neighbor, Circuit adds its address to the set.                   |
| `management.allow` | A list of prefixes, or the name of an address set.                                                                                                  |
| `"external"`       | An address set that gets its members from an external system, such as a DDoS detector.                                                              |
| `presets`          | Rules and values from public standards. You can use a full preset, or only a part of it.                                                            |

You can write a **list** in these fields:

| Rule                       | Fields                                                |
| -------------------------- | ----------------------------------------------------- |
| Firewall, NAT, and TCP MSS | `src`, `dst`, `in_interface`, `out_interface`         |
| Marking                    | `src`, `dst`, `in_interface`, `out_interface`, `dscp` |
| Flood limits               | `src`, `dst`, `in_interface`                          |
| Switch ACL                 | `vlan`, `src`, `dst`                                  |

`src_port` and `dst_port` accept a port, a range, or a list of ports and ranges, such as `dst_port: [443, { min: 8000, max: 8099 }]`.

A part can add interfaces to an **interface set**. The `interface_set` of a PPPoE server also adds the session of each subscriber to the set, while the session is up.

To define an **external set**, write `address_sets: { "ddos-targets": "external" }`. Circuit creates an empty set, and your rules can use its name. `diff` and `apply` do not change the members of the set.

Two examples of **presets** are `presets.bgp_sanity` (RFC 7454, and routes with the RPKI state Invalid) and `presets.rfc1918`. For all the presets, refer to [Globals](/guide/project#globals).

## Shared addresses

A source `snat` with `to_pool` shares a pool of public addresses between subscribers. This is carrier-grade NAT (CGNAT). All the traffic of a subscriber uses one address of the pool, with blocks of `port_set_size` TCP and UDP ports.

`port_allocation` controls how a subscriber gets its ports:

|                                       | `deterministic`                     | `dynamic`                                                                                       |
| ------------------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------- |
| Ports of a subscriber                 | One block, which is always the same | More blocks when the subscriber needs them, up to a limit that you set                          |
| Blocks that a subscriber does not use | No other subscriber can use them    | The device gives them to other subscribers, thus the pool has enough ports for more subscribers |
| Record of who used a port             | The device file shows it            | Only the log of the device shows it                                                             |
| Platform                              | RouterOS                            | FortiOS                                                                                         |

`circuit validate` checks that the pool has enough ports for the blocks. If there are not enough ports, it tells you the necessary change. For the limits of each platform, refer to [Platforms](/reference/platforms#firewall-and-services).

### Deterministic pools

Circuit calculates the pool address and the ports of each subscriber from the address of the subscriber (RFC 7422). Thus the address and the port in an abuse report identify one subscriber, and you do not need a log of each translation.

<<< @/../examples/edge-router/sites/pop-1/edge-01.ts#cgnat

To find the subscriber, run `circuit nat lookup 198.51.100.7 40000`. The command reads only the project, and not the device. If the report is about a previous day, use the project from that day:

1. To find the commit of that day, run `git log --until=<date>`.
2. Check out the commit.
3. Run `circuit nat lookup` with the address and the port from the report.

On RouterOS, each subscriber uses two firewall rules. `circuit validate` shows a warning if a pool has more subscribers than a /20, because a /20 is the largest pool that is tested.

### Dynamic pools

The device gives a block of ports to a subscriber when the subscriber needs one. When the last connection of the block ends, the device gets the block back.

<<< @/../examples/backbone/sites/south/core-02.ts#cgnat-dynamic

| Field                      | Function                                                                                                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `port_sets_per_subscriber` | The maximum number of blocks that one subscriber can have at the same time.                                                                             |
| `port_set_timeout`         | The number of seconds that a subscriber keeps a block after its last connection ends. If you do not write this field, the device uses its default time. |

If a subscriber connects again before `port_set_timeout` ends, the subscriber gets the same address and ports, and the device writes no new log line.

::: warning CAUTION
Before you use a dynamic pool, add a collector in `monitoring.syslog`. Only the device knows which subscriber had a block, thus you lose this data if you do not collect the log.
:::

The device logs each block when it gives the block to a subscriber and when it gets the block back. The log line contains the subscriber, the pool address, and the ports. FortiOS writes this log at the level `notice`. If no collector accepts that level, `circuit validate` shows a warning.

## NAT64 and DNS64

Two functions together connect hosts that have only IPv6 to IPv4 servers:

- **NAT64** (RFC 6146) translates the packets. To enable it, write a source rule with `then: "nat64"`, and write the NAT64 prefix in its `if.dst`. Each address in this prefix contains an IPv4 address (RFC 6052). If the prefix is a /96, the IPv4 address is the last 32 bits.
- **DNS64** (RFC 6147) gives these addresses to the hosts. To enable it, write `services.dns64`. If a name has only IPv4 addresses, the DNS server of the device puts each IPv4 address in `prefix`, and replies with the result. If a name has IPv6 addresses, the server replies with those addresses, and the traffic to that name stays IPv6.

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

The translated packets have the source address `to_address`, or an address from `to_pool`. If you write `to_pool`, the device gives blocks of ports to the subscribers, as in a [dynamic pool](#dynamic-pools).

The prefix is the well-known prefix `64:ff9b::/96`, or a prefix of your network:

- The well-known prefix is only for public IPv4 addresses. If the hosts connect to private addresses, such as RFC 1918 addresses, use a prefix of your network.
- The length of the prefix must be /32, /40, /48, /56, /64, or /96, and bits 64 to 71 must be zero (RFC 6052). `circuit validate` checks this.

FortiOS has NAT64 and DNS64 with `--experimental`. The other platforms reject them. For more data, refer to [Platforms](/reference/platforms).

## Marking

`qos.marking` writes a differentiated services code point (DSCP, RFC 2474) on the packets that a device routes. The next routers can then identify the type of traffic, such as calls or backups. The first rule that matches a packet marks the packet. If no rule matches a packet, the packet keeps its DSCP.

<<< @/../examples/edge-router/sites/pop-1/edge-01.ts#marking

A marking rule can match the same fields as a firewall rule, but not the connection state or the TCP flags. It can also match the `dscp` that a packet has when it comes in. `then` contains one or more of these fields:

| `then`  | Function                                                                                                                                                                                  |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dscp`  | The DSCP that the packet has when the device sends it. Write the IANA name, such as `ef`, `af41`, `cs6`, or `le`.                                                                         |
| `pcp`   | The priority code point (PCP) in the VLAN tag that the packet has when the device sends it, from 0 to 7 (IEEE 802.1Q). If the device sends a packet without a tag, the packet has no PCP. |
| `class` | The class of the packet. The packet uses the queue of this class on this device. Refer to [Quality of service](/guide/qos#classes).                                                       |

RFC 4594 gives the DSCP for each type of traffic.

RouterOS sets the DSCP, the PCP, and the class. FortiOS sets the DSCP and the class, for each session. VRP and Junos set the DSCP and the class, but only with `--experimental`. The other platforms reject marking. For more data, refer to [Platforms](/reference/platforms).

## Flood limits

`firewall.flood_limits` limits the traffic of each address before the filter rules get the traffic. The device uses the first rule that matches the traffic. Each limit in that rule counts the traffic of each address independently. The address is one destination that receives the traffic, or one source that sends it.

The `if` can match the protocol, the source, the destination, and the interface where the traffic comes in.

<<< @/../examples/backbone/sites/south/core-02.ts#flood-limits

| Limit                                                                              | Count for each address           | Unit         |
| ---------------------------------------------------------------------------------- | -------------------------------- | ------------ |
| `tcp_syn`, `udp`, `icmp`, `sctp`                                                   | packets to one destination       | `pps`        |
| `tcp_syn_from_source`                                                              | TCP SYN packets from one source  | `pps`        |
| `new_udp_sessions_from_source`, and the same with `icmp` or `sctp`                 | new sessions from one source     | `per_second` |
| `sessions_to_destination`, also with `tcp_`, `udp_`, `icmp_`, or `sctp_` before it | open sessions to one destination | `max`        |
| `sessions_from_source`, also with the same words before it                         | open sessions from one source    | `max`        |

`then` controls the traffic above a limit. The device always writes this traffic to its log.

| `then`        | Function                                                                                                                                             |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `"log"`       | The device forwards the traffic. Use this value first, to measure how much traffic your addresses get.                                               |
| `"drop"`      | The device drops the traffic. If you also write `block_source_minutes`, the device drops all the traffic from the source for that number of minutes. |
| `"syn_proxy"` | Only for `tcp_syn`. The device replies to each SYN, and forwards a connection only after its handshake is complete (RFC 4987).                       |

::: warning CAUTION
Do not use `block_source_minutes` against floods to your network. An attacker can send packets with the source address of a different host, and the device then blocks all the traffic of that host.
:::

FortiOS has flood limits. The other platforms reject them. For more data, refer to [Platforms](/reference/platforms).

## Other firewall settings

These settings are not rule lists. For the platforms that have each setting, refer to [Platforms](/reference/platforms#firewall-and-services).

| Field in `firewall` | Function                                                                                                                                                                                                                   |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tcp_mss`           | Decreases the maximum segment size (MSS) in each TCP SYN that the device routes, thus the packets fit a link with a smaller MTU. `mss` is a number, or `path_mtu`.                                                         |
| `untracked`         | Disables connection tracking for the traffic to and from these prefixes, thus a flood cannot fill the connection table.                                                                                                    |
| `conntrack_helpers` | Selects the connection tracking helpers that run: `ftp`, `tftp`, `sip`, `h323`, `pptp`, `rtsp`, or `irc`.                                                                                                                  |
| `malformed`         | If the value is `"drop"`, drops the packets that do not obey the rules of their protocol, before the firewall rules get them.                                                                                              |
| `ipsec`             | Defines IPsec tunnels by policy. The device encrypts all the traffic between two prefixes, and does not use the route of the traffic for this decision. If you want a tunnel that is an interface, use `interfaces.ipsec`. |
