---
description: Sync the devices, ports, VLANs, addresses, and cables in your project to NetBox.
---

# NetBox

`circuit sync netbox` writes the data of your project into [NetBox](https://netbox.dev). Circuit does not change the racks, the power data, or other objects that you keep in NetBox. For the plan, for CI, and for projects with more than one network, refer to [How sync works](/integrations/).

## Data

| In NetBox        | From your project                                                                                                                               |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Site             | Each `site`, with its `description` from `circuit({ sites })`                                                                                   |
| Device           | Its `site`, `role`, platform, and `model`. The model becomes the device type.                                                                   |
| Port             | Each port of the model. A port that is not in the file is off, the same as on the device.                                                       |
| Interface        | The LAGs, VLAN interfaces, bridges, loopbacks, and tunnels                                                                                      |
| VLAN             | One VLAN for each site and VLAN ID                                                                                                              |
| VRF              | Each VRF of a device                                                                                                                            |
| IP address       | Each address on a port or an interface, and the [other addresses in the project](/reference/cli#addresses), such as BGP neighbors and next hops |
| IP range         | Each DHCP pool                                                                                                                                  |
| Prefix           | Each subnet of an interface. The prefix gets the VLAN and the site of the interface.                                                            |
| Container prefix | Each prefix in `routing.bgp.originated_prefixes`                                                                                                |
| Cable            | Each `link`                                                                                                                                     |

- The name of a port in NetBox is its name on the device, such as `sfp28-1`. The label of the port is its name in Circuit, such as `sfp-1`.
- Ports and interfaces have their description, MTU, VRF, LAG, bridge, and VLANs. A port also has its `speed`, if the project sets it.
- A `link` to equipment `outside` the project does not make a cable, because the project has no port for its other end.
- If an address is the same as `connection.host`, it is the primary address of the device.

## Changes and deletions

Circuit puts the tag `circuit` on each object that it makes. It changes or deletes only objects with that tag.

| Object in NetBox                                                     | Behavior of Circuit                                                                                                     |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| The object has the tag, and is different from the project            | Circuit changes the object, and keeps the tags that you added.                                                          |
| The object has the tag, and is not in the project                    | Circuit deletes the object.                                                                                             |
| The object does not have the tag, such as a site that your team made | Circuit uses the object, but does not change it. The plan shows the object below "Circuit does not change these items". |

::: warning Device types with interface templates
Use a device type without interface templates. If a device type has interface templates, NetBox makes the ports automatically. Those ports do not have the tag. Thus, Circuit does not update them.
:::

The plan also shows the data that NetBox cannot contain:

- BGP sessions, because NetBox needs a plugin for them
- A `link` to a device that is not in the networks with this NetBox, because the cable has no second end
- A `link` that goes `through` a carrier, because NetBox keeps the line of a carrier as a circuit, not as a cable
- Prefixes that you route to a different network, and that are not on one of your interfaces
- The LAG of an EoIP tunnel, because NetBox does not put a virtual interface in a LAG. NetBox shows the tunnel without the LAG.

## Before you start

1. **Version.** Use NetBox 4.2 or a newer version.
2. **API token.** In NetBox, make an API token with write access, in **API Tokens** of your user. Circuit accepts a version 1 token or a version 2 token.
3. **Permissions.** Give the user permission to view, add, change, and delete each type of object in the list below.
4. **Role.** Give each device a `role`, such as `role: "Edge router"`. NetBox does not accept a device without a role. Thus, `circuit validate` shows an error for that device. If NetBox does not have the role, Circuit adds it.

::: details The types of objects for the token

- Tags, sites, manufacturers, and platforms
- Device types, device roles, and devices
- VRFs, VLANs, prefixes, IP ranges, and IP addresses
- Interfaces and cables.

:::

## Configuration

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

`circuit sync netbox` shows a plan such as this one, and then a prompt:

```
NetBox: 3 change(s)
  + dcim/devices edge-02
  ~ dcim/interfaces edge-01/sfp28-2
      description: null to "edge-02 sfp-1"
  - dcim/devices edge-old

  dcim/devices: 1 to add, 0 to change, 1 to delete
  dcim/interfaces: 0 to add, 1 to change, 0 to delete

Circuit does not change these items:
  dcim/sites dc-1: Circuit uses this object, but does not change it, because it does not have the tag circuit.
  BGP sessions (4): NetBox cannot contain them without a plugin.
```
