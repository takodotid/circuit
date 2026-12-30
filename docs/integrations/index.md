---
description: How circuit sync keeps NetBox, LibreNMS, PeeringDB, and Prometheus in sync with your project, what the plan shows, and how to use it in CI.
---

# How sync works

`circuit sync` copies what your project says into another system, one way. It reads only the project and that system, and never logs in to a device.

| Target                                 | What Circuit writes there                                         | What it deletes there                                |
| -------------------------------------- | ----------------------------------------------------------------- | ---------------------------------------------------- |
| [NetBox](/integrations/netbox)         | Devices, ports, VLANs, addresses, and cables                      | Only what it made, once the project no longer has it |
| [LibreNMS](/integrations/librenms)     | Devices to monitor, with SNMP settings, and a group for each site | No device and no group                               |
| [PeeringDB](/integrations/peeringdb)   | Your network's presence at each internet exchange                 | Nothing                                              |
| [Prometheus](/integrations/prometheus) | Two files in your project: targets, and SNMP credentials          | Old lines in those two files                         |

[1Password](/integrations/1password) is different. Circuit reads your secrets from it, and never writes to it.

## Set up a target

Write the target in `circuit({ integrations })`, in `circuit.ts`, as its page shows. Keep a token or an API key in your [secrets](/guide/secrets), with `secret("NAME")`.

## Run a sync

```sh
circuit sync netbox             # shows what would change, then asks
circuit sync netbox --confirm   # sends without asking
circuit sync                    # pick the target from a list
```

1. Circuit reads the project. It stops on an error, as `apply` does. A field marked 🧪 in the [feature matrix](/reference/platforms#feature-matrix) is only a warning, since a sync sends nothing to a device.
2. It asks for your secrets' password if it needs a secret, such as the target's token.
3. It reads the other system and shows the plan.
4. It asks whether to send the changes. The answer is No by default.
5. It sends the changes, then reads the other system again. If something still differs, it shows what, and exits 1.

## Read the plan

- `+` makes an object, `~` changes one, and `-` deletes one. A change shows each field before and after.
- **Left alone** lists what Circuit sees but doesn't change, each with the reason. Read it, because it often says what to remove by hand.
- A secret's value never shows.

## Use it in CI

Without a terminal and without `--confirm`, `circuit sync <target>` sends nothing. It fails the job when the other system no longer matches the project. See [Run in CI](/guide/ci#exit-codes).

## Several networks in one project

Circuit plans networks that use the same system together, so one network never deletes what another made.

| Target     | Planned together when the networks have |
| ---------- | --------------------------------------- |
| NetBox     | The same `url`                          |
| LibreNMS   | The same `url`                          |
| PeeringDB  | The same `asn`                          |
| Prometheus | The same `targets` and `auths` files    |
