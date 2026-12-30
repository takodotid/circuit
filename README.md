<p align="center">
    <a href="https://circuit.tako.id">
        <picture>
            <source media="(prefers-color-scheme: dark)" srcset="docs/public/logotype-dark.png">
            <img src="docs/public/logotype.png" alt="Circuit" width="320">
        </picture>
    </a>
</p>

<p align="center"><b>Your network, in files.</b><br>Each device has one TypeScript file. Circuit shows the changes, and then makes the device match its file.</p>

<p align="center">
    <a href="https://github.com/takodotid/circuit/actions/workflows/check.yml?query=branch%3Amain"><img src="https://github.com/takodotid/circuit/actions/workflows/check.yml/badge.svg?branch=main" alt="check"></a>
    <a href="https://github.com/takodotid/circuit/releases"><img src="https://img.shields.io/github/v/release/takodotid/circuit?label=release&color=0a47b8" alt="release"></a>
    <a href="https://www.npmjs.com/package/@takodotid/circuit"><img src="https://img.shields.io/npm/v/@takodotid/circuit?color=0a47b8" alt="npm"></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-BSL%201.1-0a47b8" alt="license"></a>
    <a href="https://circuit.tako.id"><img src="https://img.shields.io/badge/docs-circuit.tako.id-f8e347" alt="docs"></a>
</p>

<p align="center">
    <a href="https://circuit.tako.id/guide/install">Install</a> ·
    <a href="https://circuit.tako.id/guide/introduction">Guide</a> ·
    <a href="https://circuit.tako.id/academy/">Academy</a> ·
    <a href="https://circuit.tako.id/studio/">Studio</a>
</p>

The file of a device contains its ports, VLANs, addresses, routing, firewall, and users. While you type, your editor checks each name and each port.

Circuit reads the config of the device and shows you the differences. It sends the change only after you accept it. For more information, refer to the [Introduction](https://circuit.tako.id/guide/introduction).

Circuit has adapters for MikroTik RouterOS 7, Huawei VRP, Raisecom ROS, Juniper Junos, Fortinet FortiOS, and Arista EOS. An adapter for Cisco NX-OS, on the Nexus 9000 Series N9K-C9372PX-E, is coming soon. For the features of each platform, refer to [Platforms](https://circuit.tako.id/reference/platforms).

## A device

```ts
// sites/site-a/switch-01.ts
import { as64500 } from "../../circuit";
import { site_a } from "./site";

export default as64500.device({
    name: "switch-01",
    site: "site-a",
    platform: "vrp",
    model: "CE6855-48S6Q-HI",
    connection: { host: "192.0.2.2", user: "netops" },
    system: {
        users: { netops: { role: "admin", password: secret("SWITCH_01_ADMIN_PASSWORD") } },
    },
    interfaces: {
        ethernet: {
            "10g-1": { description: "edge-01 sfp28-2", trunk_vlans: ["mgmt"], link: { device: "edge-01", port: "25g-2" } },
        },
        vlan_interface: {
            mgmt: { vlan: "mgmt", addresses: [site_a.addresses.switch] },
        },
    },
    switching: {
        vlans: { mgmt: site_a.vlans.mgmt },
    },
});
```

If you write the port `"10g-49"`, the editor shows an error, because this switch does not have that port. An incorrect name, such as `trunk_vlans: ["mgnt"]`, is also an error. `circuit validate` then shows the nearest correct name, `mgmt`. For the full project, refer to [How to write a project](https://circuit.tako.id/guide/project).

## Circuit Studio

`circuit studio` opens in your browser. It shows a graph of the network, and it shows the data of the project in tables.

<picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/public/screenshots/studio-dark.png">
    <img src="docs/public/screenshots/studio-light.png" alt="The graph of an example network in Circuit Studio, with the details of the layer next to it.">
</picture>

## Install

- Linux and macOS: `curl -fsSL https://circuit.tako.id/install | sh`
- Windows, in PowerShell: `irm https://circuit.tako.id/install.ps1 | iex`

Then:

1. To start a project, run `circuit new network`.
2. Open the folder of the project in VS Code.
3. To see a menu, run `circuit` without a command.

For the full procedure, refer to [Install](https://circuit.tako.id/guide/install). For a list of all commands, refer to [the `circuit` command](https://circuit.tako.id/reference/cli).

## Contributing

[`CONTRIBUTING.md`](CONTRIBUTING.md) tells you how to change Circuit. [`DECISIONS.md`](DECISIONS.md) contains the decisions about its design.

## License

The source code of Circuit is public. Its license is the [Business Source License 1.1](LICENSE). A small organization or person can use Circuit in production without a commercial license. A larger organization needs a commercial license for production.

Four years after the publication of a version, the license of that version changes to the Apache License 2.0. [License and credits](https://circuit.tako.id/license) gives the limits.
