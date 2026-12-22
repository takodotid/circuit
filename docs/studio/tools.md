---
description: Trace an address, find the cables that carry a VLAN, and test a firewall or a route policy.
---

# Tools

Studio's **Tools** help when something doesn't reach where it should. They read your files, so they show what your config means, not what a device did.

| Your question                                    | Tool                                        |
| ------------------------------------------------ | ------------------------------------------- |
| Who has this address, and how do we reach it?    | [Trace an address](#trace-an-address)       |
| Which cables carry this VLAN from here to there? | [VLAN path](#vlan-path)                     |
| Does the firewall let this packet through?       | [Test a firewall](#test-a-firewall)         |
| Does this BGP route get accepted, and with what? | [Test a route policy](#test-a-route-policy) |

The page's address holds what you asked, so you can bookmark a result or send it to a teammate.

## Trace an address

Type an address, such as `192.0.2.5`, and press **Trace**. Studio shows:

| Part                       | What it tells you                                                                                     |
| -------------------------- | ----------------------------------------------------------------------------------------------------- |
| The first line             | The range the address is in, and what uses the address, such as a DHCP pool                           |
| Held by                    | The device and interface that have it                                                                 |
| How each device reaches it | Its own address, a connected prefix, or a static route. The longest prefix wins in each routing table |
| Rules that name it         | Each firewall rule, NAT rule, and ACL whose addresses or address sets cover it                        |

Routes a device learns from BGP or OSPF are not in your files. So a device that shows **no route in the project** may still reach the address.

## VLAN path

Pick a VLAN and two devices, and press **Find the path**. Studio finds the fewest cables that carry the VLAN from one to the other. **Show in the graph** lights the path on the VLANs layer.

## Test a firewall

1. Pick the device and its chain: `input` (to the device), `forward` (through it), or `output` (from it).
2. Describe the packet, such as its protocol, source, and destination port. Leave out what you don't know.
3. Press **Test**.

Studio checks each rule in order, and says why a rule doesn't match. The first rule that matches decides. If none does, the chain's `default_action` decides, and a chain without one accepts.

Studio stops at a rule that needs something you left empty, such as the destination port. It says what the rule needs. It passes over a rule that already fails on something you gave, such as the protocol.

A rule written with a list, such as several sources or an interface set, shows as one rule for each value, as the device gets it.

## Test a route policy

1. Pick the device and the policy. Each policy says which BGP sessions use it for import or export.
2. Describe the route: its prefix, AS path, RPKI state, communities, and large communities. Write the AS path as it arrives, prepends too, such as `6939 64501`.
3. Press **Test**.

Studio shows what each rule matched, changed, and decided, in order, then what the accepted route carries. A route no rule accepts is rejected. A `{ communities }` rule shows as the rules Circuit writes for it.

For prefix sets:

- **A set written in your files** holds a route whose prefix is one of the set's prefixes, or is inside one.
- **A set from a registry** (one with `source`) is not in your files, because only `circuit diff` and `circuit apply` fetch it. Tick the sets the route is in.

::: details Write a link to a result yourself

| Tool                | Example                                                                                                  |
| ------------------- | -------------------------------------------------------------------------------------------------------- |
| Trace an address    | `/tools/trace/192.0.2.5`                                                                                 |
| VLAN path           | `/tools/vlan?vlan=users&from=sw-01&to=sw-02`                                                             |
| Test a firewall     | `/tools/firewall?device=edge-01&chain=input&protocol=tcp&src=203.0.113.1&dst_port=179&state=new`         |
| Test a route policy | `/tools/policy?device=edge-01&policy=transit-import&prefix=203.0.113.0/24&as_path=6939+64501&rpki=valid` |

:::
