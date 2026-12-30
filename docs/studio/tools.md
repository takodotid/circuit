---
description: Find an address, find the cables that have a VLAN, and test a firewall or a route policy.
---

# Tools

The **Tools** in Studio help you when traffic does not get to its destination. The tools read only your files. Thus, they show the result of your config, not the behavior of a device.

| Your question                                                            | Tool                                          |
| ------------------------------------------------------------------------ | --------------------------------------------- |
| Which device has this address, and how do packets get to it?             | ["Trace an address"](#trace-an-address)       |
| Which cables have this VLAN between two devices?                         | ["VLAN path"](#vlan-path)                     |
| Does the firewall accept this packet?                                    | ["Test a firewall"](#test-a-firewall)         |
| Does the policy accept this BGP route, and how does it change the route? | ["Test a route policy"](#test-a-route-policy) |

The name of each tool is the label that you see in Studio.

The address of the page contains your input. Thus, you can bookmark a result or send it to a teammate.

## Trace an address

Open "Trace an address". Type an address, such as `192.0.2.5`, and press **Trace**. Studio shows:

| Part                       | Contents                                                                                                                   |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| The first line             | The range that contains the address, and the function that uses the address, such as a DHCP pool                           |
| "Devices with the address" | The device and the interface that have the address                                                                         |
| "Routes to the address"    | An address of the device, a connected prefix, or a static route. In each routing table, the device uses the longest prefix |
| "Rules with the address"   | Each firewall rule, NAT rule, and ACL with an address or an address set that includes the address                          |

Your files do not contain the routes that a device learns from BGP or OSPF. If a device shows **no route in the project**, it is possible that the device has a route to the address.

## VLAN path

Select a VLAN and two devices, and press **Find the path**. Studio finds the path with the smallest number of cables between the devices that all have the VLAN. **Show in the graph** highlights the path on the VLANs layer.

## Test a firewall

1. Select the device and its chain: `input` (to the device), `forward` (through the device), or `output` (from the device).
2. Enter the data of the packet, such as its protocol, source, and destination port. If you do not know a value, keep its field empty.
3. Press **Test**.

Studio checks the packet against each rule in sequence. If a rule does not match, Studio tells you the cause. The first rule that matches gives the result. If no rule matches, the `default_action` of the chain gives the result. A chain without a `default_action` accepts the packet.

If a rule uses a value that you did not enter, such as the destination port, Studio stops at that rule. It tells you which value is missing. However, if a different value of the packet does not match, such as the protocol, Studio continues with the next rule.

Studio also stops at a rule with an `"external"` address set, because only the device knows the addresses in that set.

A rule can have a list, such as many sources or an interface set. Studio then shows one rule for each value, because the device gets one rule for each value.

## Test a route policy

1. Select the device and the policy. Each policy shows the BGP sessions that use it for import or export.
2. Enter the data of the route: its prefix, AS path, RPKI state, communities, and large communities.
3. Press **Test**.

Write the AS path as the device receives it, with each prepend, such as `6939 64501`. If you do not enter the AS path or the RPKI state, Studio stops at a rule that uses that value. If you do not enter the communities, the route has no communities.

Studio shows the rules in sequence. For each rule, it shows the match, the changes, and the result. For an accepted route, "The route after the policy" shows the attributes. If no rule accepts a route, the policy rejects the route. For a `{ communities }` rule, Studio shows the rules that Circuit writes for it.

There are two types of prefix sets:

- **A set in your files** contains its prefixes. A route is in the set if its prefix is in the set, or is a part of a prefix in the set.
- **A set from a registry** has a `source`. Its prefixes are not in your files, because only `circuit diff` and `circuit apply` fetch them. Select the sets that contain the route.

::: details Write the link to a result

| Tool                  | Example                                                                                                  |
| --------------------- | -------------------------------------------------------------------------------------------------------- |
| "Trace an address"    | `/tools/trace/192.0.2.5`                                                                                 |
| "VLAN path"           | `/tools/vlan?vlan=users&from=sw-01&to=sw-02`                                                             |
| "Test a firewall"     | `/tools/firewall?device=edge-01&chain=input&protocol=tcp&src=203.0.113.1&dst_port=179&state=new`         |
| "Test a route policy" | `/tools/policy?device=edge-01&policy=transit-import&prefix=203.0.113.0/24&as_path=6939+64501&rpki=valid` |

:::
