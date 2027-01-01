---
description: How to write the configuration of a tenant or a provider in one file, and add it to each device with include and merge.
---

# Parts and merge

A **part** is configuration that one file adds to a device in a different file. For example, a part can contain the VLAN and the ports of a tenant, or the BGP sessions of a provider.

Circuit knows only devices. A tenant or a provider is a group that you define, and you select the configuration in each group.

## One file for each tenant

The tenant in this example comes from the [colocation example](/guide/examples#colocation-with-tenants). Its file adds VLANs and ports to the router and to the switch. For the router, the file also adds a VRF with a BGP session, and an ACL rule:

<<< @/../examples/colocation/tenants/terramix.ts

One file joins all the tenants:

<<< @/../examples/colocation/tenants/index.ts

Each device gets its parts through `include`. The device file uses `merge` to add the rules of the tenants to its rule list:

<<< @/../examples/colocation/sites/dc-1/edge-01.ts#include

<<< @/../examples/colocation/sites/dc-1/edge-01.ts#acls

## The functions

| Code                                        | Function                                                                                                                                                                                                           |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `part("device", {...})`                     | Defines a part of a device. Write the part below the hostname of the device. Circuit checks a part as it checks a device. For [the keys of your own adapter](/guide/adapters#new-keys), write `as64500.part(...)`. |
| `part("acl", [...])`                        | Defines rules for a [rule list](/guide/rules#rule-order) in a device file. The other types of rules are `filter`, `nat`, `policy`, and `policy-routing`.                                                           |
| `merge([terramix, elemech])`                | Joins tenants. The function joins their parts by hostname, and puts their rule lists in sequence.                                                                                                                  |
| `include: [tenants.parts]`                  | Adds the part to the device that has the same hostname. The device can then use all the names in the part.                                                                                                         |
| `merge([own_rule, tenants.rules.edge_acl])` | Adds the rules of the tenants to the rule list of the device.                                                                                                                                                      |

Circuit stops with an error in these conditions:

- Two tenants give different values to the same name, such as two IDs for one VLAN name. The error shows the two files.
- No device uses the rules of a `part`.
- A part has a hostname that is not a device of the network.
- One `merge` contains the same tenant two times.

## The result of merge

You do not need the `...` syntax of TypeScript. The field that contains `merge` controls the type of the result:

- **A list field:** The result is one flat list. If the list is a [rule list](/guide/rules#rule-order), it keeps all the items in sequence. All other lists keep each item one time.
- **A map field,** such as parts, VLANs, or interfaces: The result is one map with all the keys. If one key has two values, Circuit shows an error. If a rule list comes from two sources, Circuit also shows an error.
- **No field,** such as `export const tenants = merge([...])`: If all the items are maps, the result is a map. If not, the result is a list.

## Write each value in full

Write the names, the addresses, the VLAN IDs, and the secrets of each tenant in the file of that tenant. A text search then finds each value.

If many tenants have the same structure, a function in `lib/` can make their parts. However, the person who changes that function must know some TypeScript.
