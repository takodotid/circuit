---
description: Sync the devices, ports, VLANs, addresses, and cables in your project into NetBox.
---

# NetBox

`circuit sync netbox` writes what your project says into [NetBox](https://netbox.dev). Racks, power, and anything else you keep in NetBox stay yours. [How sync works](/integrations/) explains the plan, CI, and several networks.

## What it syncs

| In NetBox        | From your project                                                                                                                      |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Site             | Each `site`, with its `description` from `circuit({ sites })`                                                                          |
| Device           | Its `site`, `role`, platform, and `model`, which becomes the device type                                                               |
| Port             | Every port of the model. One the file doesn't write is off, as on the device                                                           |
| Interface        | LAGs, VLAN interfaces, bridges, loopbacks, and tunnels                                                                                 |
| VLAN             | One for each site and VLAN ID                                                                                                          |
| VRF              | Each VRF of a device                                                                                                                   |
| IP address       | Each address on a port or interface, and the [others the project knows](/reference/cli#addresses), such as BGP neighbors and next hops |
| IP range         | Each DHCP pool                                                                                                                         |
| Prefix           | Each subnet an interface is on. It gets the VLAN and site                                                                              |
| Container prefix | Each prefix in `routing.bgp.originated_prefixes`                                                                                       |
| Cable            | Each `link`                                                                                                                            |

- A port has the device's own name for it, such as `sfp28-1`. Its label is Circuit's name, such as `25g-1`.
- Ports and interfaces carry their description, MTU, VRF, LAG, bridge, and VLANs.
- The address equal to `connection.host` is the device's primary address.

## What it changes and deletes

Circuit puts the tag `circuit` on everything it makes, and changes or deletes only objects with that tag.

| In NetBox                                 | What Circuit does                                                     |
| ----------------------------------------- | --------------------------------------------------------------------- |
| Has the tag, and differs from the project | Changes it, and keeps the tags you added                              |
| Has the tag, and is gone from the project | Deletes it                                                            |
| Has no tag, such as a site your team made | Uses it, but never changes it. The plan lists it under **Left alone** |

::: warning Device types with interface templates
NetBox makes the ports itself when a device type has interface templates. Those ports have no tag, so Circuit never updates them. Use a device type without interface templates.
:::

The plan also lists what NetBox has no place for:

- BGP sessions, because NetBox needs a plugin for them.
- A `link` to a device that is not in the project, because the cable has nothing to end on.
- A `link` that goes `through` a carrier, because NetBox keeps a carrier's line as a circuit, not a cable.
- Prefixes routed elsewhere that no interface of yours is on.

## Before you start

1. **Use NetBox 4.2 or later.**
2. **Make an API token that can write**, under your user's API Tokens in NetBox. The user must be able to view, add, change, and delete each kind of object below.
3. **Give every device a `role`**, such as `role: "Edge router"`. NetBox needs one, so `circuit validate` stops on a device without it. If NetBox has no role of that name yet, Circuit adds it.

::: details The kinds of object the token needs
Tags, sites, manufacturers, platforms, device types, device roles, VRFs, VLANs, devices, interfaces, prefixes, IP ranges, IP addresses, and cables.
:::

## Set it up

```ts
// circuit.ts
integrations: {
    netbox: { url: "https://netbox.example.com", api_token: secret("NETBOX_API_TOKEN") },
},
```

Then set the token:

```sh
circuit secrets set NETBOX_API_TOKEN
```

## Sync NetBox

`circuit sync netbox` shows a plan such as this one, then asks:

```
NetBox: 3 change(s)
  + dcim/devices edge-02
  ~ dcim/interfaces edge-01/sfp28-2
      description: null to "edge-02 25g-1"
  - dcim/devices edge-old

  dcim/devices: 1 to create, 0 to change, 1 to delete
  dcim/interfaces: 0 to create, 1 to change, 0 to delete

Left alone:
  dcim/sites dc-1: in NetBox without the tag circuit, so Circuit uses it as it is.
  BGP sessions (4): NetBox has no place for them without a plugin.
```
