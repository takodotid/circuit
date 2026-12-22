---
description: Sort the packets an interface sends into classes, send each class from its own queue, and give each customer a rate of its own.
---

# Quality of service

When a link is full, quality of service decides what goes first. You put traffic in **classes**, say which ports' marks you **trust**, and send each class from its own queue with a **scheduler**.

This router sends to a radio link of 95 Mbit/s. Calls go first, and backups wait:

```ts
// edge-01.ts
interfaces: {
    ethernet: {
        "1g-1": {
            description: "Radio to the next site",
            addresses: ["192.0.2.1/30"],
            qos_trust: ["dscp"],
            scheduler: "radio",
        },
    },
},
qos: {
    classes: {
        voice: { dscp: ["ef"] },
        "best-effort": { dscp: ["cs0"] },
        bulk: { dscp: ["cs1", "le"] },
    },
    default_class: "best-effort",
    schedulers: {
        radio: {
            rate: "95M",
            queues: [
                { class: "voice", priority: "strict", max: "20M" },
                { class: "best-effort", share: 80 },
                { class: "bulk", share: 20 },
            ],
        },
    },
},
```

| To                                             | Write                                                            |
| ---------------------------------------------- | ---------------------------------------------------------------- |
| Set the DSCP a packet leaves with              | [`qos.marking`](/guide/rules#marking)                            |
| Sort packets into classes                      | [`qos.classes`](#classes)                                        |
| Let the marks that arrive pick the class       | [`qos_trust`](#what-a-port-trusts), on an interface              |
| Send each class from its own queue             | [`qos.schedulers`](#schedulers), and `scheduler` on an interface |
| Hold an interface, or each customer, to a rate | [`rate_limit`](#a-rate-for-each-customer), on an interface       |

An interface here is a port, a LAG, or a VLAN interface. For what each platform builds, see [Platforms](/reference/platforms#firewall-and-services).

## Classes

A class lists the DSCPs of its packets (RFC 2474), and a DSCP is in one class at most. `default_class` takes every packet that no other class takes, and `classes` needs it. RFC 4594 says which DSCP each kind of traffic takes, such as `ef` for calls and `cs6` for routing protocols.

The routers of one network sort traffic alike. So the campus example writes its classes once:

<<< @/../examples/campus/circuit.ts#classes

### Which class a packet takes

The first of these that fits:

1. the class a marking rule gives it: its `class`, or the class that lists the DSCP it writes
2. where its port trusts the DSCP, the class that lists the DSCP it leaves with
3. where its port trusts the PCP, the class that lists the PCP it arrives with
4. `default_class`

What `default_class` lists only shows what it holds.

::: warning FortiOS sorts sessions, not packets
The first packet of a session picks the class of every packet of it, both ways. So a reply takes the class of its request, whatever DSCP it carries. A marking rule marks only the packets that go the way of the first one.
:::

### By address or port

To sort packets by their address or port, write a marking rule. It can write a DSCP, or give the packet a class:

<<< @/../examples/campus/sites/library/library-01.ts#class

`class` picks the queue on this device only. The packet leaves with its DSCP unchanged, unless the rule also sets `dscp`, so the next device sorts it by its DSCP.

### By the priority in the VLAN tag

A class can also list PCPs, the priority in the VLAN tag a packet arrives with (IEEE 802.1Q). Use it for devices that set a PCP and no DSCP, such as a switch that tags the calls of older phones:

<<< @/../examples/campus/sites/library/library-01.ts#pcp

A packet that arrives without a tag has PCP 0. A marking rule's `pcp` changes the PCP a packet leaves with, not its class.

## What a port trusts

A port trusts nothing unless its `qos_trust` says so. What arrives on it takes `default_class`, unless a marking rule gives it a class. So a customer that marks everything EF doesn't jump the queue.

| `qos_trust`       | What picks the class         |
| ----------------- | ---------------------------- |
| Not written       | Marking rules only           |
| `["dscp"]`        | The DSCP                     |
| `["pcp"]`         | The PCP                      |
| `["dscp", "pcp"]` | The DSCP first, then the PCP |

The library's router trusts the DSCP its own network's routers set, but no DSCP a laptop sets:

<<< @/../examples/campus/sites/library/library-01.ts#trust

- **Trust changes no packet.** Trusted or not, a packet leaves with the DSCP it arrived with. To overwrite it, write a [marking](/guide/rules#marking) rule with `in_interface`.
- **A VLAN tag ends at the router.** So a routed packet leaves with the PCP a marking rule sets.
- **What the device sends itself** arrives on no port, so trust doesn't change its class.

`validate` warns when the classes list DSCPs or PCPs that no port trusts, because then only marking rules give those classes.

## Schedulers

A scheduler has one queue for each class, and `validate` names any class without one. This is the field station's:

<<< @/../examples/campus/sites/field-station/field-01.ts#queues

| Field                | What it does                                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------------------------------- |
| `rate`               | The rate of everything the interface sends.                                                                   |
| `priority: "strict"` | Sends the queue before every weighted queue. Several strict queues take turns.                                |
| `max`                | Caps a strict queue, so it can't starve the others. What comes faster is dropped.                             |
| `share`              | A weighted queue's part of what the strict queues leave, in percent. The shares of a scheduler add up to 100. |
| `depth_packets`      | The most packets the queue holds. See [Queue depth and RED](#queue-depth-and-red).                            |
| `red`                | Drops some packets before the queue is full.                                                                  |

- **Set `rate` below the slowest link** on the way, such as a radio, or below the interface's own speed. Packets wait in their queues only when more comes than the rate.
- **A share is not a cap.** When a queue sends less than its share, the others take the rest.
- **Don't write `shaping` or `rate_limit.output` on the same interface.** Write the scheduler's `rate` instead.
- **What the device sends itself** goes into its class's queue too. On FortiOS it takes `default_class`.
- **On a switch** such as a CloudEngine, a port has 8 queues, and a scheduler has one strict queue.

## Queue depth and RED

`depth_packets` is the most packets a queue holds. What comes while it is full is dropped, which is called tail drop. A deeper queue drops less in a burst, but a packet at its end waits longer. Without `depth_packets`, the queue keeps the platform's own depth.

`red` drops packets at random before the queue is full: random early detection (RFC 2309). A TCP sender slows down when it loses a packet, so the queue stays short. `red` needs `depth_packets`.

| The queue is, on average      | What RED does                                  |
| ----------------------------- | ---------------------------------------------- |
| Below `min_threshold_percent` | Drops nothing early                            |
| Between the two               | Drops at random, more often as the queue fills |
| Above `max_threshold_percent` | Drops every packet that comes                  |

The thresholds need tuning for each link, and RFC 7567 no longer asks for RED by default. They are the same for every packet of a queue: `af41`, `af42`, and `af43` are dropped alike. Thresholds for each drop precedence (WRED) are not built yet ([#215](https://github.com/takodotid/circuit/issues/215)).

## A rate for each customer

`rate_limit` holds an interface to a rate as a whole, with `input` and `output`. Its `per_prefix` gives each customer on the interface a rate of its own. Write either, or both. The library's guest Wi-Fi uses both:

<<< @/../examples/campus/sites/library/library-01.ts#per-prefix

| `per_prefix`      | What gets the rates               |
| ----------------- | --------------------------------- |
| `ipv4: 32`        | Each IPv4 address                 |
| `ipv6: 128`       | Each IPv6 address                 |
| `ipv6: 56`        | Each customer's /56               |
| `input`, `output` | The rate each one sends, and gets |

- Write it on the interface toward the customers. What arrives is counted by its source, and what leaves by its destination.
- Beside the interface's own `input` and `output`, the customers share those rates, each up to its own.
- A customer's IPv4 and IPv6 traffic each get the rates.
- Hosts that make their IPv6 addresses in one /64 need `ipv6: 128`. Each address a host makes then gets the rates.

[Platforms](/reference/platforms#interfaces) says where it works.

## Two rates

`input` or `output` can take two rates, as RFC 2698 describes. What comes above the first rate is marked, so the devices after it drop it first:

```ts
// edge-01.ts, in interfaces.ethernet
"10g-1": {
    description: "Transit customer",
    addresses: ["198.51.100.1/30"],
    rate_limit: { input: { cir: "100M", bc: 1_250_000, pir: "200M", be: 2_500_000, exceed: { dscp: "af12" } } },
},
```

| Traffic                 | What happens                     |
| ----------------------- | -------------------------------- |
| Within `cir`            | Passes unchanged                 |
| Between `cir` and `pir` | Passes with the DSCP of `exceed` |
| Above `pir`             | Dropped                          |

`bc` is the burst of `cir`, and `be` the burst of `pir`, in bytes. The DSCP a packet arrives with doesn't matter (RFC 2698 calls that color-blind).

EOS builds it for `input`, and the other platforms refuse it. The page of each [platform](/reference/platforms) says why.
