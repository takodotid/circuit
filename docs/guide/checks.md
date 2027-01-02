---
description: The built-in checks of Circuit, how to write a check, and the errors and warnings of circuit validate.
---

# Checks and errors

In `circuit.ts`, the `checks` field enables the built-in checks of Circuit and adds the checks that you write. `circuit validate` runs all these checks. If a check finds a problem, `diff` and `apply` also stop.

## Built-in checks

```ts
// circuit.ts
checks: {
    exports_end_in_reject: true,
    imports_end_in_accept_or_reject: true,
    untrusted_vlans: { filtering_devices: ["edge-01"] },
},
```

| Check                             | Rule                                                                                                                                                                                                     |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `untrusted_vlans`                 | Only your `filtering_devices` have an address on a VLAN with `untrusted: true`. This VLAN shares a port or a LAG with other VLANs only on those devices, on links to those devices, or on `mixed_links`. |
| `exports_end_in_reject`           | Each BGP export policy ends with a rule that rejects all other routes. The check ignores each neighbor with the `role` `customer`.                                                                       |
| `imports_end_in_accept_or_reject` | Each BGP import policy ends with a rule that accepts all routes or rejects all routes.                                                                                                                   |
| `native_vlans_are_dead_ends`      | A native VLAN is native on a maximum of one trunk of a device. No other port or LAG of that device has this VLAN.                                                                                        |
| `tunnels_outside_offered`         | The local address of a GRE, VXLAN, or IPsec tunnel is not in a prefix that you announce through the same tunnel.                                                                                         |
| `same_vlan_ids`                   | A VLAN name has the same ID on all devices.                                                                                                                                                              |

To enable a check, write `true`. Only `untrusted_vlans` is different, because it has settings:

- `filtering_devices`: the names of the devices that filter the traffic.
- `mixed_links`: the links between two switches on which trusted VLANs and untrusted VLANs are permitted. This setting is optional. Write each link as a pair of device names, such as `[["switch-01", "switch-02"]]`.

## Your checks {#your-own-checks}

To add a check, give it a name in `checks`, and write a function as its value. The function gets the network, and gives a list of the problems that it finds.

The function in this example comes from the [edge router example](/guide/examples#an-edge-router). In that project, `circuit.ts` enables the function with `checks: { imports_filtered: importsFiltered }`:

<<< @/../examples/edge-router/lib/checks.ts

The function gets a copy of the network, thus it cannot change the project. The copy contains:

- the `asn`, the `prefixes`, and the `devices` of the network
- each device with all its parts
- each neighbor with the settings of its group
- the real rules of each `call` and each `{ communities }` rule
- the real interfaces of each interface set
- the real prefixes of the address set that `management.allow` gives

There is one exception. If PPPoE sessions join an interface set, the copy contains the name of the set. The interface of a PPPoE session is there only while the session is up.

The function gives a list with one item for each problem. If there is no problem, the list is empty. Each item has a `message`. If the item also has a `device` and a `path`, Circuit shows the file and the line of the problem.

To calculate with IP addresses, use the global `address`: `.contains(outer, inner)`, `.overlaps(a, b)`, `.family(x)`, `.host(x)`, `.first(x)`, and `.last(x)`.

Only the files in `lib/` can import from Circuit, and they can import only types.

## The errors and warnings of validate

Your editor finds most errors while you type. `circuit validate` finds the other errors, and shows the file and the line:

```
sites/site-a/switch-01.ts:30: switch-01: switching.stp.mod: Circuit has no field with this name. The nearest name is mode.
tenants/terramix.ts:21: switch-01: interfaces.ethernet.sfp-5.descripton: Circuit has no field with this name. The nearest name is description.
```

`circuit validate` **stops** if it finds one of these errors:

- a key that Circuit does not know, or a name that the device does not have
- a port that the device model does not have
- a secret that is not encrypted
- a `link` without a `link` at the other end
- a field with two different values from two sources
- a [rule list](/guide/rules#rule-order) from two sources, or a part with rules that no device uses
- a device file with no device, or with two devices
- two devices with the same hostname
- a site with no device, or a part for a hostname that is not a device
- `untrusted: true` while the check `untrusted_vlans` is off
- a field that the platform does not have
- an experimental feature, which is a feature that is not tested on a real device

If you want to use an experimental feature, add `--experimental` to the command.

`circuit validate` also compares the devices with each other. It stops if two devices do not agree. It compares these items:

- the two ends of a link: their VLANs, LAG, MTU, speed, and addresses. If one end cannot have a `native_vlan`, such as a FortiGate, the other end can have one that no other port, LAG, or interface of its device uses.
- the addresses in each VRF, because two devices cannot have the same address
- the two ends of a BGP session, a tunnel, a pseudowire, a targeted LDP session, or an OSPF virtual link
- the VRRP groups on one segment
- the provider edge (PE) routers of a VPLS
- the routers on the path of an RSVP-TE tunnel

`circuit validate` **shows a warning** and continues if the configuration can run, but possibly has an error. Examples are:

- The description of a port with a `link` does not give the device and the port at the other end.
- The description of a port gives a device and a port of the project, but the port has no `link`.
- A VLAN has a different name at each end of a link.
- Two loopbacks have the same address, which is correct only for anycast.
- An external system writes the members of an address set.
- A class uses a DSCP or a PCP that no port trusts. Refer to [Quality of service](/guide/qos#trusted-marks).
- A DHCPv6 server is on an interface, but the router advertisements of that interface do not tell the hosts to use DHCPv6.

## The limits of the editor

- If a map of a part contains an incorrect key, the editor does not show an error. An example is an incorrect port in a tenant file. Only `circuit validate` finds this error.
- If a device file contains `address_sets: merge([a, b])`, the editor cannot read the names of these sets, and shows false errors. Write the full map in the device file, or add the map with `include`.
- If you write `const two = merge([rule_a, rule_b])`, the editor shows the error `then is written two times`. To prevent this error, write `part("filter", [rule_a, rule_b])`.
- If you merge `bgpNeighbors()` with other addresses, the result does not contain the addresses of the neighbors. Use `bgpNeighbors()` as a full address set.
