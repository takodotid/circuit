---
description: Circuit keeps one TypeScript file for each network device, shows the changes, and makes the device match the file.
---

# Introduction

With Circuit, you write the configuration of each network device in a TypeScript file, and Circuit makes the device match the file.

You keep the files in a git repository, with one file for each device. Terraform and Ansible do this for servers. Circuit does it for routers, switches, and firewalls.

<FlowDiagram />

## How Circuit works

1. Write the configuration of a device in its file: ports, VLANs, addresses, routing, firewall, and more.
2. To check the full project, run `circuit validate`.
3. To compare the device with its file, run `circuit diff <device>`. Circuit reads the device and shows the plan, which is each change that it will make.
4. To make the changes, run `circuit apply <device>`. Circuit shows the plan again, and sends it after your approval.
5. Commit the files. Git then keeps the author, the date, and the message of each change.

After Circuit sends a change, it logs in to the device again. Circuit keeps the change only if it can log in. For the full procedure, refer to [Make a change](/guide/apply).

## Principles

1. **The device file is the full configuration.** A device runs only the configuration in its file. If the file does not contain a port, Circuit disables that port. If the file does not contain a user or a service, Circuit removes the user or disables the service.
2. **If a field is not in the file, the feature is off.** You write only the features that you use. There is no `enabled: false`.
3. **The fields have the same names for all vendors.** You write `access_vlan` or `ssh`, and each device gets the commands of its vendor. If a device does not have a feature that you wrote, `circuit validate` shows an error, and Circuit sends no commands.
4. **The editor checks names while you type.** Each VLAN, interface, policy, and port that you use must be on that device. If a name is incorrect, the editor shows an error.
5. **Circuit does not add values.** If you do not write a default or a description, Circuit does not write it for you. Circuit can only show a warning.
6. **Secrets are encrypted.** In a device file, a password is `secret("NAME")`. The encrypted value is in `.circuit/secrets`. Refer to [Secrets](/guide/secrets).
7. **The data in Circuit comes from published standards.** Examples are the BGP roles and the bogon list. The sources are RFCs, IANA, and other published documents. Refer to [Standards](/reference/standards). The decisions about your network stay in your project.

## Devices

Circuit configures devices with MikroTik RouterOS, Huawei VRP, Raisecom ROS, Juniper Junos, Fortinet FortiOS, and Arista EOS. For the versions and the features of each platform, refer to [Platforms](/reference/platforms).

If you do not know a word, refer to the [glossary](/reference/glossary).

## Next steps

1. [Install](/guide/install) Circuit, and start a project.
2. Write [your first project](/guide/project).
3. [Make a change](/guide/apply) on a device.
