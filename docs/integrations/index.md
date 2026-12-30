---
description: circuit sync makes NetBox, LibreNMS, PeeringDB, and Prometheus agree with your project. This page tells you how to read the plan and how to use sync in CI.
---

# How sync works

`circuit sync` copies the data of your project into a different system, in one direction. It reads only the project and that system. It does not log in to a device.

| Target                                 | Data that Circuit writes                                              | Data that Circuit deletes                                                |
| -------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| [NetBox](/integrations/netbox)         | Devices, ports, VLANs, addresses, and cables                          | Only the objects that Circuit made and that you removed from the project |
| [LibreNMS](/integrations/librenms)     | The devices to monitor, with SNMP settings, and a group for each site | No devices and no groups                                                 |
| [PeeringDB](/integrations/peeringdb)   | The connections of your network to each internet exchange             | No data                                                                  |
| [Prometheus](/integrations/prometheus) | Two files in your project: the targets and the SNMP credentials       | Lines in those two files that do not agree with the project              |

[1Password](/integrations/1password) is different. Circuit reads your secrets from 1Password, and does not write to it.

## Configure a target

Write the target in `circuit({ integrations })`, in `circuit.ts`. The page of the target shows an example. Keep a token or an API key in your [secrets](/guide/secrets), with `secret("NAME")`.

## Run a sync

```sh
circuit sync netbox             # shows the changes, then a prompt
circuit sync netbox --confirm   # sends the changes without a prompt
circuit sync                    # shows a list of targets
```

1. Circuit reads the project. If the project has an error, Circuit stops, the same as `apply`.
2. If Circuit needs a secret, such as the token of the target, it shows a prompt for the password.
3. Circuit reads the other system and shows the plan.
4. Circuit shows a prompt before it sends the changes. The default answer is "No".
5. Circuit sends the changes, and then reads the other system again. If there is a difference, Circuit shows the difference and exits with code 1.

For a field with the mark 🧪 in the [feature matrix](/reference/platforms#feature-matrix), Circuit only shows a warning. A sync does not send data to a device. Thus, an experimental field cannot cause a problem on a device.

## Read the plan

- `+` adds an object, `~` changes an object, and `-` deletes an object. For a change, the plan shows each field before and after the change.
- "Circuit does not change these items" is a list at the end of the plan. It gives the cause for each item. Read this list, because it can show objects that you must remove manually.
- The plan does not show the value of a secret.

## Use it in CI

Without a terminal and without `--confirm`, `circuit sync <target>` does not send changes. If the other system does not match the project, the command fails. Refer to [Run in CI](/guide/ci#exit-codes).

## More than one network in a project

If two or more networks use the same system, Circuit makes one plan for all of them. Thus, one network does not delete the objects of a different network. For the login, Circuit uses the token or the key of the first network in `circuit.ts` that has the target.

| Target     | Circuit makes one plan if the networks have                      |
| ---------- | ---------------------------------------------------------------- |
| NetBox     | The same `url`                                                   |
| LibreNMS   | The same `url`                                                   |
| PeeringDB  | The same `asn`, also if only one of the networks has `peeringdb` |
| Prometheus | The same `targets` file and the same `auths` file                |
