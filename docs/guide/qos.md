---
description: How to put packets into classes, send each class from its queue, and give a rate to each customer.
---

# Quality of service

When a link is full, quality of service (QoS) controls which traffic goes first. You divide the traffic into **classes**, and you select which marks each port **trusts**. A **scheduler** then sends each class from its queue.

The router in this example sends to a radio link of 95 Mbit/s. Calls go first, and backups wait:

```ts
// edge-01.ts
interfaces: {
    ethernet: {
        "mgmt-1": {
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

| Task                                                 | Field                                                            |
| ---------------------------------------------------- | ---------------------------------------------------------------- |
| Set the DSCP of the packets that the device sends    | [`qos.marking`](/guide/rules#marking)                            |
| Put packets into classes                             | [`qos.classes`](#classes)                                        |
| Select the class from the marks of a received packet | [`qos_trust`](#trusted-marks), on an interface                   |
| Send each class from its queue                       | [`qos.schedulers`](#schedulers), and `scheduler` on an interface |
| Limit an interface, or each customer, to a rate      | [`rate_limit`](#a-rate-for-each-customer), on an interface       |

On this page, an interface is a port, a LAG, or a VLAN interface. For the features of each platform, refer to [Platforms](/reference/platforms#firewall-and-services).

## Classes

The differentiated services code point (DSCP) is a mark in the IP header of a packet (RFC 2474). A class contains the DSCPs of its packets, and one DSCP can be in only one class. `default_class` gets each packet that no other class gets. If you write `classes`, you must also write `default_class`.

RFC 4594 gives the DSCP for each type of traffic, such as `ef` for calls and `cs6` for routing protocols.

All the routers of a network must use the same classes. Thus the campus example defines its classes one time, in `circuit.ts`:

<<< @/../examples/campus/circuit.ts#classes

### The class of a packet

Circuit configures the device to use the first item in this list that applies to the packet:

1. A marking rule. The packet gets the `class` of the rule, or the class of the DSCP that the rule writes.
2. The DSCP, if the port trusts the DSCP. The packet gets the class of the DSCP that it has when the device sends it.
3. The priority code point (PCP), if the port trusts the PCP. The packet gets the class of the PCP that it has when it comes in.
4. The class in `default_class`.

The DSCPs that you write in the default class are only information for the reader. They do not change which packets the default class gets.

::: info NOTE
FortiOS puts sessions into classes, and not packets. The first packet of a session selects the class of all the packets in the session, in the two directions. Thus a reply gets the class of its request, and the DSCP of the reply has no effect. A marking rule marks only the packets that go in the direction of the first packet.
:::

### By address or port

To put packets into a class by their address or port, write a marking rule. The rule can write a DSCP, or give the packet a class:

<<< @/../examples/campus/sites/library/library-01.ts#class

`class` selects the queue only on this device. If the rule does not also set `dscp`, the DSCP of the packet does not change, and the next device uses this DSCP.

### By the priority in the VLAN tag

The PCP is the priority in the VLAN tag of a packet (IEEE 802.1Q). A class can also contain PCPs, and one PCP can be in only one class. Use PCPs for devices that set a PCP but no DSCP. An example is a switch that tags the calls of phones that cannot set a DSCP:

<<< @/../examples/campus/sites/library/library-01.ts#pcp

If a packet has no VLAN tag when it comes in, its PCP is 0. The `pcp` of a marking rule changes the PCP of the packet that the device sends, but does not change the class of the packet.

## Trusted marks

If you do not write `qos_trust`, the port trusts no marks. All the traffic that comes in on the port gets the default class, unless a marking rule gives it a different class. Thus a customer that marks all its traffic as EF does not go before the other customers.

| `qos_trust`       | Source of the class          |
| ----------------- | ---------------------------- |
| not written       | only marking rules           |
| `["dscp"]`        | the DSCP                     |
| `["pcp"]`         | the PCP                      |
| `["dscp", "pcp"]` | the DSCP first, then the PCP |

In this example, the router of the library trusts the DSCP on the ports to the other routers of the network. It does not trust the DSCP that a laptop sets:

<<< @/../examples/campus/sites/library/library-01.ts#trust

- **Trust does not change packets.** On a trusted port or not, a packet keeps the DSCP that it had when it came in. To change the DSCP, write a [marking](/guide/rules#marking) rule with `in_interface`.
- **The router removes the VLAN tag of a packet that it routes.** Thus only a marking rule sets the PCP of a routed packet.
- **Trust does not apply to the packets that the device creates.** These packets do not come in on a port.

`circuit validate` shows a warning if the classes contain DSCPs or PCPs that no port trusts, because only marking rules can use these classes.

## Schedulers

A scheduler has one queue for each class, thus a scheduler needs `classes`. If a class has no queue, `circuit validate` shows the name of the class. The scheduler in this example is for the field station:

<<< @/../examples/campus/sites/field-station/field-01.ts#queues

| Field                | Function                                                                                                                                                                                |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rate`               | The total rate of the traffic that the interface sends.                                                                                                                                 |
| `priority: "strict"` | The interface sends this queue before all the weighted queues. If there is more than one strict queue, these queues send in turns.                                                      |
| `max`                | The maximum rate of a strict queue. The device drops the traffic above this rate, thus the other queues can always send.                                                                |
| `share`              | The part of the remaining rate that a weighted queue gets, in percent. The remaining rate is the rate that the strict queues do not use. The total of the shares in a scheduler is 100. |
| `depth_packets`      | The maximum number of packets in the queue. Refer to [Queue depth and RED](#queue-depth-and-red).                                                                                       |
| `red`                | The thresholds at which the device starts to drop some packets before the queue is full.                                                                                                |

- **Set `rate` below the slowest link on the path, or below the speed of the interface.** An example of a slow link is a radio link. Packets wait in their queues only when the traffic is more than `rate`.
- **A share is not a limit.** If a queue sends less than its share, the other queues use the remaining rate.
- **Do not write `shaping` or `rate_limit.output` on the same interface.** The `rate` of the scheduler replaces them.
- **The packets that the device creates also go into the queue of their class.** On FortiOS, these packets get the default class.
- **On a switch such as a CloudEngine**, a port has 8 queues, and a scheduler can have only one strict queue.

## Queue depth and RED

`depth_packets` is the maximum number of packets in a queue. When the queue is full, the device drops the packets that come in. The name of this behavior is tail drop. A deeper queue drops less traffic in a burst, but the last packet in the queue waits longer. If you do not write `depth_packets`, the queue has the default depth of the platform.

`red` enables Random Early Detection (RED, RFC 2309), which drops packets at random before the queue is full. When a TCP sender loses a packet, it sends more slowly, thus the queue stays short. `red` needs `depth_packets`.

| Average length of the queue   | Effect of RED                                                           |
| ----------------------------- | ----------------------------------------------------------------------- |
| Below `min_threshold_percent` | RED drops no packets.                                                   |
| Between the two thresholds    | RED drops packets at random, and drops more packets as the queue fills. |
| Above `max_threshold_percent` | RED drops all the packets that come in.                                 |

Adjust the thresholds for each link. RFC 7567 replaced RFC 2309, and does not recommend RED as the default.

The thresholds are the same for all the packets of a queue, thus the device drops `af41`, `af42`, and `af43` in the same proportion. Weighted RED (WRED) uses different thresholds for each drop precedence, but it is not available in Circuit. For the status of this feature, refer to [issue #215](https://github.com/takodotid/circuit/issues/215).

## A rate for each customer

The `input` and the `output` of `rate_limit` limit the full interface. The `per_prefix` of `rate_limit` limits each customer on the interface. You can write one of these limits, or the two together. The guest Wi-Fi of the library uses the two together:

<<< @/../examples/campus/sites/library/library-01.ts#per-prefix

| `per_prefix`      | Function                                                                           |
| ----------------- | ---------------------------------------------------------------------------------- |
| `ipv4: 32`        | Limits each IPv4 address.                                                          |
| `ipv6: 128`       | Limits each IPv6 address.                                                          |
| `ipv6: 56`        | Limits the /56 of each customer.                                                   |
| `input`, `output` | The rate that each customer can send, and the rate that each customer can receive. |

You must write `ipv4` and `ipv6` together.

- Write `per_prefix` on the interface to the customers. The device uses the source address to count the traffic that comes in, and the destination address to count the traffic that goes out.
- If the interface also has an `input` and an `output`, all the customers share these rates. Each customer can use a maximum of its `per_prefix` rate.
- The device counts the IPv4 traffic and the IPv6 traffic of a customer independently, and each of them gets the full rate.
- If hosts create their IPv6 addresses in one shared /64, write `ipv6: 128`. The limit then applies to each address that a host creates.

For the platforms that have this feature, refer to [Platforms](/reference/platforms#interfaces).

## Two rates

`input` and `output` can each have two rates (RFC 2698). The device marks the traffic above the first rate, and the next devices on the path can then drop this traffic first:

```ts
// edge-01.ts, in interfaces.ethernet
"sfp-1": {
    description: "Transit customer",
    addresses: ["198.51.100.1/30"],
    rate_limit: { input: { cir: "100M", bc: 1_250_000, pir: "200M", be: 2_500_000, exceed: { dscp: "af12" } } },
},
```

| Traffic                 | Result                                                 |
| ----------------------- | ------------------------------------------------------ |
| Up to `cir`             | The device sends the packet without a change.          |
| Between `cir` and `pir` | The device sends the packet with the DSCP of `exceed`. |
| Above `pir`             | The device drops the packet.                           |

`bc` is the burst size of `cir`, and `be` is the burst size of `pir`, in bytes. The DSCP that a packet has when it comes in has no effect. RFC 2698 calls this mode color-blind.

EOS has this feature for `input`. The other platforms reject it. For the cause, refer to the page of each [platform](/reference/platforms).
