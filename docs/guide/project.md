---
description: The files of a Circuit project, and an example of a network file, a site file, and a device file.
---

# Your first project

On this page, you write a project for one site with a router and a switch. The files on this page are complete, and pass `circuit validate`. To make the project folder, run `circuit new`. For the procedure, refer to [Install](/guide/install#start-a-project).

## Layout

```
circuit.ts                  the network: its AS, prefixes, communities, sites, and checks
sites/site-a/site.ts        the values that more than one device at site-a uses
sites/site-a/edge-01.ts     one file for each device
sites/site-a/switch-01.ts
tenants/                    the config that each tenant adds to the devices, if you have tenants
lib/                        your checks, if you write checks
```

- Circuit first reads `circuit.ts`, and then reads each `.ts` file in `sites/`. Each file in `sites/` is one device, but `site.ts` is not a device.
- Circuit reads a file in `tenants/` or `lib/` only if a different file imports it. For the use of these folders, refer to [Parts and merge](/guide/parts) and [Checks](/guide/checks).
- Circuit does not read the other folders. You can use them for your files.

First write a value in the device file. If a second device needs the same value, move the value to `site.ts` or `circuit.ts`.

## The network

```ts
// circuit.ts

export const as64500 = circuit({
    asn: 64500,
    prefixes: {
        site_a: { v4_1: "203.0.113.0/24", v6_1: "2001:db8:100::/48" },
    },
    communities: {
        groups: { transit: { value: 1 }, exchange: { value: 2 }, customer: { value: 3 } },
        learned_from_group: { code: 1 },
        do_not_announce_to_as: { code: 100 },
        blackhole: { code: 666 },
    },
    sites: {
        "site-a": { description: "A colocation site: one router and one switch." },
    },
    checks: {
        exports_end_in_reject: true,
        imports_end_in_accept_or_reject: true,
        same_vlan_ids: true,
    },
});
```

| Field          | Function                                                                                                                                                                   |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `asn`          | Your AS number. BGP uses this number, unless a device sets `routing.bgp.asn`. This field is optional, because some networks, such as an office network, have no AS number. |
| `prefixes`     | Your address blocks. Each block has a name that the device files use.                                                                                                      |
| `communities`  | Your BGP community scheme. Refer to [BGP communities](/guide/communities).                                                                                                 |
| `sites`        | The `description` of each site. If your communities tag routes by site, each site also needs a `number`.                                                                   |
| `checks`       | The built-in checks that you enable, and the checks that you write. Refer to [Checks and errors](/guide/checks).                                                           |
| `models`       | The hardware models that Circuit does not have. This field is optional. Refer to [A new model](#a-new-model).                                                              |
| `adapters`     | The adapters of your project, for an OS that Circuit does not have. This field is optional. Refer to [Your own adapter](/guide/adapters).                                  |
| `integrations` | The systems that `circuit sync` updates, such as NetBox. This field is optional. Refer to [Integrations](/integrations/).                                                  |
| `secrets`      | A different secrets file for this network, such as `{ file: ".circuit/lab-secrets" }`. This field is optional. Refer to [Lab and staging](/guide/secrets#lab-and-staging). |

Use the AS number in the name of the network, such as `as64500`. If you have two networks, write two `circuit()` calls, and export each network with a different name.

## A site

```ts
// sites/site-a/site.ts

export const site_a = literal({
    timezone: "UTC",
    addresses: {
        management_lan: "192.0.2.0/25",
        gateway: "192.0.2.1/25",
        switch: "192.0.2.2/25",
    },
    vlans: {
        mgmt: { id: 99, description: "Management" },
    },
});
```

- `literal` keeps the exact type of each value. The editor can then check the value in each field that uses it.
- Write an address one time, with its prefix length (`192.0.2.1/25`). If a field needs only the host address, such as `next_hop`, Circuit removes the length.
- To add a VLAN to a device, use the full VLAN from the site: `vlans: { mgmt: site_a.vlans.mgmt }`.

## A device

Each device has one file, which contains `export default <network>.device({...})`. This is the file of the switch:

```ts
// sites/site-a/switch-01.ts

import { as64500 } from "../../circuit";
import { site_a } from "./site";

export default as64500.device({
    name: "switch-01",
    site: "site-a",
    role: "Switch",
    platform: "vrp",
    model: "CE6855-48S6Q-HI",
    connection: { host: "192.0.2.2", user: "netops" },

    system: {
        timezone: site_a.timezone,
        users: { netops: { role: "admin", password: secret("SWITCH_01_ADMIN_PASSWORD") } },
    },
    management: { allow: [site_a.addresses.management_lan], ssh: {} },

    interfaces: {
        ethernet: {
            "sfp-1": { description: "edge-01 sfp28-2", trunk_vlans: ["mgmt"], link: { device: "edge-01", port: "sfp-2" } },
        },
        vlan_interface: {
            mgmt: { vlan: "mgmt", addresses: [site_a.addresses.switch] },
        },
    },
    switching: {
        vlans: { mgmt: site_a.vlans.mgmt },
        stp: { mode: "rstp" },
    },
    routing: {
        static_routes: [{ prefix: presets.default_routes.ipv4, next_hop: site_a.addresses.gateway }],
    },
});
```

| Field            | Function                                                                                                                                                                              |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`           | The hostname of the device.                                                                                                                                                           |
| `include`        | The sources of the [parts](/guide/parts) of the device. Write this field immediately after `name`.                                                                                    |
| `site`           | The site of the device. The editor shows the names of your sites.                                                                                                                     |
| `role`           | The function of the device as free text, such as `Router`. `circuit sync` needs this field for [NetBox](/integrations/netbox).                                                        |
| `platform`       | The operating system: `routeros`, `vrp`, `raisecom-ros`, `junos`, `fortios`, or `eos`.                                                                                                |
| `model`          | The hardware model, which gives the port names.                                                                                                                                       |
| `connection`     | The `host` and the `user` that Circuit uses to log in. You can also write a `port`, and a `console` for a serial console.                                                             |
| the other fields | `system`, `management`, `monitoring`, `interfaces`, `switching`, `services`, `routing`, `firewall`, and `qos`. To read the description of a field, point to the field in your editor. |

- **The name of a port** is `<type>-<number>`, such as `sfp-1`. The number is the number that the real device shows at the port. For example, the first SFP+ port of a QFX5100 is `sfp-0`. Circuit writes the name in the format of the vendor, such as `sfp28-1` on RouterOS or `10GE1/0/1` on VRP. If the model does not have the port, `circuit validate` shows an error.
- **A link has two ends.** Write `link` on the port at each end. Also write the device and the port of the other end in the `description`, such as `switch-01 10GE1/0/1`. If the description does not contain the other end, Circuit shows a warning, but does not change the description. It also shows a warning if the description gives a port of a different device, but the port has no `link`.
- **A cable can go to equipment that is not in the project**, such as a carrier, an exchange, or a server. Write its name: `link: { outside: "Example ISP" }`. [Studio](/studio/#the-graph) then shows this equipment. Circuit does not check the other end.

The router also has BGP with one transit, a firewall, and NAT:

::: details sites/site-a/edge-01.ts

```ts
// sites/site-a/edge-01.ts

import { as64500 } from "../../circuit";
import { site_a } from "./site";

export default as64500.device({
    name: "edge-01",
    site: "site-a",
    role: "Router",
    platform: "routeros",
    model: "CCR2216-1G-12XS-2XQ",
    connection: { host: "192.0.2.1", user: "netops" },

    system: {
        timezone: site_a.timezone,
        users: { netops: { role: "admin", password: secret("EDGE_01_ADMIN_PASSWORD") } },
    },
    management: { allow: "management", ssh: {} },

    interfaces: {
        ethernet: {
            "sfp-1": { description: "Hurricane Electric", addresses: ["198.51.100.2/30"] },
            "sfp-2": { description: "switch-01 10GE1/0/1", trunk_vlans: ["mgmt"], link: { device: "switch-01", port: "sfp-1" } },
        },
        vlan_interface: {
            mgmt: { vlan: "mgmt", addresses: [site_a.addresses.gateway] },
        },
    },
    switching: {
        vlans: { mgmt: site_a.vlans.mgmt },
    },

    routing: {
        static_routes: [{ prefix: as64500.prefixes.site_a.v4_1, blackhole: true, description: "Our IPv4 block" }],
        bgp: {
            originated_prefixes: [as64500.prefixes.site_a.v4_1],
            neighbors: {
                "hurricane-electric": {
                    address: "198.51.100.1",
                    remote_as: 6939,
                    description: "Hurricane Electric",
                    role: "provider",
                    import_policy: "transit-import",
                    export_policy: "transit-export",
                    communities: { groups: ["transit"] },
                },
            },
        },
        prefix_sets: {
            ours: { prefixes: as64500.prefixes.site_a },
        },
        policies: {
            "transit-import": merge([
                presets.bgp_sanity,
                { if: { prefix_set: "ours" }, then: "reject" },
                { communities: "import" },
                { then: "accept" },
            ]),
            "transit-export": [{ communities: "export" }, { if: { prefix_set: "ours" }, then: "accept" }, { then: "reject" }],
        },
    },

    firewall: {
        address_sets: {
            management: [site_a.addresses.management_lan],
            "bgp-neighbors": bgpNeighbors(),
        },
        interface_sets: {
            uplinks: ["sfp-1"],
        },
        filter: {
            input: {
                default_action: "drop",
                rules: [
                    { if: { connection_state: ["established", "related"] }, then: "accept" },
                    { if: { protocol: "icmp" }, then: "accept" },
                    {
                        description: "BGP",
                        if: { src_address_set: "bgp-neighbors", protocol: "tcp", dst_port: presets.ports.bgp },
                        then: "accept",
                    },
                    { description: "SSH", if: { src_address_set: "management", protocol: "tcp", dst_port: 22 }, then: "accept" },
                ],
            },
            forward: {
                rules: [
                    { if: { connection_state: ["established", "related"] }, then: "accept" },
                    {
                        description: "New connections from the internet",
                        if: { in_interface_set: "uplinks", connection_state: ["new"] },
                        then: "drop",
                    },
                ],
            },
        },
        nat: {
            source: [
                {
                    description: "Management to the internet",
                    if: { src: site_a.addresses.management_lan, out_interface_set: "uplinks" },
                    then: "masquerade",
                },
            ],
        },
    },
});
```

:::

For a description of all the fields, refer to [Every field](/reference/fields/device).

## A new model

Circuit has the models on which it was tested. The page of each [platform](/reference/platforms) shows them. If your device has a supported OS, but a different model, add the model in `circuit.ts`. [`circuit learn`](/reference/cli#learn) reads the device through SSH or a console cable, and writes the model for you:

<<< @/../examples/edge-router/circuit.ts#models

A device then uses the name in `model`, such as `model: "RB760iGS"`. The editor completes its ports, and `circuit validate` checks them.

| Field            | Function                                                                                                                                                                                                                                                                                                                                |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ports`          | The ports of each type, with the numbers that the real device shows. Write `rj45`, `sfp`, `qsfp`, `qsfpdd`, or `osfp`, and `mgmt` for the management ports. With `rj45: 5`, the ports are `rj45-1` to `rj45-5`. With `sfp: { from: 0, to: 47 }`, the ports are `sfp-0` to `sfp-47`.                                                     |
| `spelling`       | The port name on the device. `{n}` is the number of the port. If the name on the device has a different number, write for example <code v-pre>{n-1}</code>. If the ports of one type have different names, write a name for each range of numbers, such as `"0-23"`. A type with one port can have a name without `{n}`, such as `dmz`. |
| `speeds`         | All speeds of each type, or of each range of numbers. Circuit uses the highest speed to check `speed`, `fec`, and some rates, and Studio shows all speeds. Without this field, Circuit does not know the speeds.                                                                                                                        |
| `switch_chip`    | The switch chip. On RouterOS, Circuit uses it to find the [functions of the hardware](/reference/routeros#switch-chips). If the model has no switch chip, do not write this field.                                                                                                                                                      |
| `serial_console` | Write `false` if the device has no serial console.                                                                                                                                                                                                                                                                                      |

Before the first apply:

- Write all ports of the device. Circuit cannot configure a port that is not in `ports`.
- Compare the names in `spelling` with the names on the device.
- Read the result of `circuit diff` fully. We did not test Circuit on your model, and Circuit does not know the limits of its hardware.

## Check the project

```sh
circuit validate
```

```
✔ 2 device(s), no errors.
```

If there are no errors, [send the configuration to a device](/guide/apply). If you want a project that is nearer to your network, copy one of the [example projects](/guide/examples).

## Globals

These are the built-in functions and values of Circuit. You can use them in each file without an import.

| Global                             | Function                                                                                                                                                                                                 |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `circuit({...})`                   | Defines a network. The `device({...})` function of the network defines one device, in the file of that device.                                                                                           |
| `adapter({...})`                   | Defines an adapter for an OS that Circuit does not have. Refer to [Your own adapter](/guide/adapters).                                                                                                   |
| `part(kind, value)`                | Defines a [part](/guide/parts), which you write in one file and use in a different file. The type is `"device"` or a type of rule list: `"filter"`, `"nat"`, `"acl"`, `"policy"`, or `"policy-routing"`. |
| `merge([...])`                     | Joins items into one list or one map. The field that contains `merge` controls the type of the result.                                                                                                   |
| `literal(value)`                   | Keeps the exact type of a value. The editor can then check the value in each field that uses it.                                                                                                         |
| `secret(name)`, `secretFile(path)` | Refers to a [secret](/guide/secrets). Circuit reads the value of the secret only when a command needs it.                                                                                                |
| `bgpNeighbors()`                   | Defines an address set. Circuit fills the set with the address of each BGP neighbor of the device.                                                                                                       |
| `presets`                          | Contains values from public standards: `bogons` (RFC 6890), `bogon_asns`, `rfc1918`, `default_routes`, `ports`, `bgp_sanity`, `bad_tcp_flags`, `udp_amplifiers`, and `ipsec_rfc8247`.                    |
| `address`                          | Contains functions that calculate with IP addresses, for [your checks](/guide/checks#your-own-checks) (RFC 4632, RFC 4291).                                                                              |

The names of data use `snake_case`: fields, `presets`, and your variables. The names of functions use `camelCase`.

## The `.circuit` folder

Circuit writes all the files in this folder. Do not edit these files manually. If you want to change a file, use the command in the table. Commit the full folder. Git ignores `.circuit/cache/`.

| Entry                       | Content                                                                           | Simple | Full |
| --------------------------- | --------------------------------------------------------------------------------- | :----: | :--: |
| `.circuit/version`          | The version of Circuit that the project runs. `circuit update` changes this file. |   ✅   |  ❌  |
| `.circuit/secrets`          | Your encrypted [secrets](/guide/secrets). `circuit secrets` changes this file.    |   ✅   |  ✅  |
| `.circuit/types/`           | The types for your editor. `circuit update` writes these files again.             |   ✅   |  ❌  |
| `.circuit/hooks/pre-commit` | The [commit check](/guide/secrets#the-commit-check).                              |   ✅   |  ✅  |
| `.circuit/cache/`           | Temporary files.                                                                  |   ✅   |  ✅  |

In a [full install](/guide/install#full-install), `package.json` pins the version, and the types come from the Circuit package in `node_modules`.
