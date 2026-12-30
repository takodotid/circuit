---
description: Every circuit command and its options.
---

# The `circuit` command

Run `circuit` alone for a menu, or run a command straight away. If you leave out an argument, such as the device, Circuit asks for it.

| Command                             | Does                                                     |
| ----------------------------------- | -------------------------------------------------------- |
| [`validate`](#validate)             | Checks the whole project                                 |
| [`diff`](#diff)                     | Shows what would change on a device                      |
| [`apply`](#apply)                   | Makes a device match its file                            |
| [`exec`](#exec)                     | Runs read-only commands on a device                      |
| [`bgp`](#bgp)                       | Shows a device's live BGP sessions                       |
| [`access-console`](#access-console) | Opens a device's serial console                          |
| [`communities`](#communities)       | Prints what each BGP community means                     |
| [`addresses`](#addresses)           | Shows used and free address space                        |
| [`nat lookup`](#nat-lookup)         | Finds the subscriber behind a NAT address and port       |
| [`sync`](#sync)                     | Updates NetBox, LibreNMS, PeeringDB, or Prometheus       |
| [`studio`](#studio)                 | Opens Circuit Studio in your browser                     |
| [`rename`](#rename)                 | Renames a device everywhere in the project               |
| [`fmt`](#fmt)                       | Tidies spacing and line breaks                           |
| [`secrets`](#secrets)               | Edits, lists, and encrypts the project's secrets         |
| [`new`](#new)                       | Starts a project                                         |
| [`update`](#update)                 | Moves the project, or Circuit itself, to a newer version |
| [`uninstall`](#uninstall)           | Removes Circuit from this machine                        |
| [`migrate`](#migrate)               | Converts a Circuit 0.x project to v1                     |

- Circuit works on the project in the current folder, or in the nearest parent folder that has a `circuit.ts`.
- `circuit <command> --help` lists a command's options. `circuit --version` prints Circuit's version.
- Without a terminal, Circuit asks nothing. See [Run in CI](/guide/ci).

<MenuDiagram />

## Core

### `validate`

Checks the whole project. Touches no device.

```sh
circuit validate
```

| Option           | Does                                                                                                                         |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `--experimental` | Lets a field marked 🧪 in the [feature matrix](/reference/platforms#feature-matrix) through, as a warning. Test it yourself. |

### `diff`

Reads the device and shows what would change. Sends nothing. Exits 1 if something would change.

```sh
circuit diff edge-01
```

| Option           | Does                                                                    |
| ---------------- | ----------------------------------------------------------------------- |
| `--secrets`      | Shows the plan with every secret sent again, as `apply --secrets` does. |
| `--console`      | Goes through the serial console on a jump host instead of SSH.          |
| `--experimental` | Lets 🧪 fields through, as [`validate`](#validate) does.                |

### `apply`

Shows the same plan as `diff`, then sends it once you say yes. See [Make a change](/guide/apply).

```sh
circuit apply edge-01
circuit apply edge-01 --secrets # after you change a password
```

| Option                 | Does                                                                                                                           |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `--confirm`            | Sends without asking.                                                                                                          |
| `--secrets`            | Sends every secret again. Use it to change a password, because devices never show passwords.                                   |
| `--rollback <minutes>` | How long before the device undoes the change if Circuit can't log back in. Default 10. RouterOS, Junos, FortiOS, and EOS only. |
| `--force`              | Sends even when the [path check](/guide/apply#the-path-check) fails.                                                           |
| `--console`            | Goes through the serial console on a jump host instead of SSH.                                                                 |
| `--experimental`       | Lets 🧪 fields through, and runs [the checks afterwards](/guide/apply#checking-afterwards) where they are 🧪.                  |

## Utilities

### `exec`

Runs read-only commands on the device and prints the output. Secrets show as `<redacted>`. `execute` works too.

```sh
circuit exec edge-01 '/ip route print where dst-address=0.0.0.0/0'
circuit exec edge-01 --file look.txt
circuit exec fw-01 --vdom root 'show firewall DoS-policy'
circuit exec fw-01 --global 'show system np6'
```

| Option                | Does                                                                                     |
| --------------------- | ---------------------------------------------------------------------------------------- |
| `--file <path>`       | Also runs each line of this file. Blank lines and lines that start with `#` are skipped. |
| `--timeout <seconds>` | How long each command may take. Default 90.                                              |
| `--vdom <name>`       | FortiOS with VDOMs: runs the commands in this VDOM.                                      |
| `--global`            | FortiOS with VDOMs: runs the commands in the settings the whole device shares.           |
| `--console`           | Goes through the serial console on a jump host instead of SSH.                           |

Circuit refuses any command that could change the device, and any command with a line break, a Tab, or another control character, before it connects. Every part of a command must only read, so a pipe that writes a file, like Junos's `| save`, is refused too.

| Platform     | Allowed                                                                                                                                                           |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RouterOS     | `print`, `monitor`, `ping`, `traceroute`, `torch`, `export`, and the like, also joined by `;` or in `:put [...]` and `:foreach`. Write the command's name in full |
| VRP          | `display ...`, with filters that only print, like `\| include`                                                                                                    |
| Raisecom ROS | `show ...`                                                                                                                                                        |
| Junos        | `show ...`, with pipes that only print, like `\| match` and `\| display`, and no `;`. Also [`show` on the PFE](/reference/junos#reading-the-pfe)                  |
| FortiOS      | `show ...`, `get ...`, and read-only `diagnose` / `execute`, like `execute ping`                                                                                  |
| EOS          | `show ...`, with filters that only print, like `\| include` and `\| json`                                                                                         |

With `--vdom` or `--global`, Circuit enters the VDOM or `config global` itself and leaves it at the end. It enters a VDOM only if the device lists it, since `edit` would create one.

::: tip Git Bash on Windows
Set `MSYS_NO_PATHCONV=1` first, or `/ip ...` turns into a Windows path.
:::

### `bgp`

Shows each BGP neighbor next to its live session. Works on RouterOS. On the other platforms it is 🧪: add `--experimental`, and compare what it shows with the device.

```sh
circuit bgp edge-01
circuit bgp edge-01 --neighbors hurricane --wait # wait until it's up
circuit bgp edge-01 --log 10                     # plus 10 minutes of BGP log
```

```
┌────────────────────┬───────┬──────────┬──────────────┬─────────────┬──────────────────────────────────────┐
│ Neighbor           │ State │ Prefixes │ Uptime       │ Remote      │ Why                                  │
├────────────────────┼───────┼──────────┼──────────────┼─────────────┼──────────────────────────────────────┤
│ hurricane-electric │ up    │   987654 │ 1w2d03:04:05 │ 203.0.113.1 │                                      │
│ de-cix-rs-v4       │ DOWN  │        0 │ -            │ 192.0.2.1   │ limit exceeded: over 100000 prefixes │
└────────────────────┴───────┴──────────┴──────────────┴─────────────┴──────────────────────────────────────┘
1/2 up
```

| Option                | Does                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------ |
| `--neighbors <regex>` | Shows only the neighbors whose name matches this regular expression.                                         |
| `--wait [count]`      | Reads again every 15 seconds until every neighbor shown is up, or `count` of them. Exits 1 if time runs out. |
| `--max <seconds>`     | How long `--wait` waits at most. Default 600.                                                                |
| `--log [minutes]`     | Also prints the device's BGP log of the last minutes. Default 5. RouterOS and EOS only.                      |
| `--clear-limit`       | Clears the sessions that closed on their prefix limit. RouterOS and EOS only. Not together with `--wait`.    |
| `--experimental`      | Reads a platform where `circuit bgp` is 🧪 in the [feature matrix](/reference/platforms#feature-matrix).     |

::: warning Several sessions closed on their limit at once?
Look for a leak upstream before you use `--clear-limit`.
:::

### `access-console`

Opens the device's serial console, already logged in.

```sh
circuit access-console core-01                           # interactive, Ctrl-] to leave
circuit access-console core-01 'display interface brief' # send a line, print the answer
```

| Option  | Does                                      |
| ------- | ----------------------------------------- |
| `--raw` | Skips the login, such as for a boot menu. |

| Before a line | Does                                                   |
| ------------- | ------------------------------------------------------ |
| `@wait=N:`    | Waits for N quiet seconds, then sends the line.        |
| `@if=TEXT=>`  | Sends the line only if the last output ends with TEXT. |

::: warning
Circuit doesn't check these lines as `exec` does, so a line can change the device.
:::

### `communities`

Prints what each BGP community means, for a looking glass. If several networks have [communities](/guide/communities), give the network.

```sh
circuit communities                # NLNOG's community,description lines
circuit communities --format alice # Alice-LG's [bgp_communities] section
circuit communities --format json  # the IETF YANG model's JSON
circuit communities > as64500.txt  # into a file
```

| `--format` | For                                                                                                                                                                  |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nlnog`    | The default. The NLNOG Looking Glass's `communities/asNNN.txt`, which bgp.tools reads too.                                                                           |
| `alice`    | The `[bgp_communities]` section of an Alice-LG config.                                                                                                               |
| `json`     | [draft-ietf-grow-yang-bgp-communities](https://datatracker.ietf.org/doc/draft-ietf-grow-yang-bgp-communities/), which the NLNOG Looking Glass also reads from a URL. |

In `nlnog`, `nnn` is any number, and `$0` is what it matched. In `alice`, `*` is any number, and `$2` is the third part.

### `addresses`

Shows what address space is used, and what is free.

```sh
circuit addresses                 # the space your networks own, what uses it, and what is free
circuit addresses 198.51.100.0/24 # only inside this prefix
circuit addresses --length 29     # the free /29s instead
circuit addresses --format json   # for a script
```

```
198.51.100.0/24, prefixes ours.v4 in circuit.ts, originated by edge-01
  198.51.100.8/29, 4 free, next 198.51.100.11
      198.51.100.9  edge-01 terramix-internet
      198.51.100.10  next hop for 198.51.100.66/32 on edge-01
  198.51.100.64/27, 3 free, next 198.51.100.67
      198.51.100.65  edge-01 shared
      198.51.100.66  proxy ARP on edge-01 shared
      198.51.100.70-198.51.100.94  DHCP pool shared on edge-01
  free: 198.51.100.0/29, 198.51.100.16/28, 198.51.100.32/27, 198.51.100.96/27, 198.51.100.128/25
```

Your space is each prefix in `circuit({ prefixes })` and in a device's `originated_prefixes`. Addresses used outside your space come last.

These pools are in use too, each listed with its device:

- A NAT pool (`to_pool`), and the subscribers it serves (`if.src`).
- A PPPoE server's `pool` and `local_address`, the pool of the prefixes it delegates, and the pool its sessions take a /64 from.
- The `pool` of an IPsec remote access.

A pool that is no prefix shows as a range:

```
198.51.100.0/27  NAT pool for 100.64.0.0/22 on edge-01
100.64.0.2-100.64.63.254  PPPoE pool olt-1 on bng-01
100.64.0.0/22  subscribers of NAT pool 198.51.100.0/27 on edge-01
```

It reads only the project, so it doesn't know addresses a device gave out, such as DHCP leases.

### `nat lookup`

Finds the subscriber behind a NAT pool address and port, or where a subscriber leaves. For an abuse report, give the public address and port.

```sh
circuit nat lookup 198.51.100.7 40000 # who was behind this address and port
circuit nat lookup 100.64.0.243       # where this subscriber leaves
circuit nat lookup 198.51.100.7       # every subscriber that shares this pool address
circuit nat lookup 198.51.100.7 --format json
```

```
edge-01: 198.51.100.7:40000 is 100.64.0.243 (to_pool 198.51.100.0/27, ports 39328-41343)
```

::: warning For a past day, use that day's config
The answer comes from the project, never from a device. Find the commit of that day with `git log --until=<date>`, check it out, and run the command there.
:::

| You give                             | You get                                                                             |
| ------------------------------------ | ----------------------------------------------------------------------------------- |
| A pool address and a port            | The subscriber, from each device with a source NAT `to_pool` that holds the address |
| A subscriber's address (in `if.src`) | Its pool address and its block of ports                                             |
| A pool address alone                 | Its subscribers: 64 at most in text, all of them in JSON                            |

Circuit says so when it can't name a subscriber, and exits 1 when it finds nothing:

- A port below 1024, or past the last block, is in no block.
- An address in no pool gets a list of the pools there are.
- For a `dynamic` pool, only the device's log of its blocks has the answer.

See [Shared addresses](/guide/rules#shared-addresses).

### `sync`

Updates NetBox, LibreNMS, PeeringDB, or Prometheus to match the project. See [How sync works](/integrations/).

```sh
circuit sync netbox             # shows what would change in NetBox, then asks
circuit sync librenms --confirm # sends without asking
```

The target is `netbox`, `librenms`, `peeringdb`, or `prometheus`.

| Option      | Does                  |
| ----------- | --------------------- |
| `--confirm` | Sends without asking. |

### `studio`

Opens Circuit Studio in your browser. Its options are in [Studio](/studio/#start-it).

```sh
circuit studio
```

### `rename`

Renames a device everywhere in the project.

```sh
circuit rename edge-01 edge-02
```

1. Circuit shows every line that has exactly `"edge-01"`, such as its `name` and links to it.
2. If the file is named after the device, it asks whether to rename `edge-01.ts` too. Yes is the default, and imports follow.
3. It lists lines that mention `edge-01` inside other text, such as a description. Those are yours to change.
4. It writes the changes once you say yes.

| Option      | Does                            |
| ----------- | ------------------------------- |
| `--file`    | Renames the device's file too.  |
| `--no-file` | Keeps the file's name as it is. |
| `--confirm` | Writes without asking.          |

Then run `circuit apply edge-02`, so the device gets its new hostname.

### `fmt`

Tidies spacing and line breaks. Nothing else changes.

```sh
circuit fmt         # every .ts file of the project
circuit fmt --check # changes nothing, and fails if a file needs tidying
```

Both `circuit fmt` and VS Code's Prettier extension read the style from `.editorconfig`: 4 spaces, lines up to 140 characters, LF line endings. A `.prettierrc.json`, if you add one, goes on top.

## Secrets

Each `secrets` command except `forget` works on `.circuit/secrets`, or on another file with `--file <path>`. See [Secrets](/guide/secrets).

| Command                      | Does                                                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `secrets`                    | `secrets edit` in a terminal, `secrets list` without one.                                                     |
| `secrets edit`               | Opens every secret, decrypted, in a text editor in the terminal.                                              |
| `secrets list`               | Lists every secret and how it is stored, and the ones the config needs but the file lacks. Shows no values.   |
| `secrets get [name]`         | Prints one secret, decrypted.                                                                                 |
| `secrets set [name] [value]` | Adds or changes a secret. An `op://` value keeps it in 1Password.                                             |
| `secrets delete [name]`      | Deletes a secret. `--confirm` skips the question.                                                             |
| `secrets encrypt`            | Encrypts every value typed into the file in plain text.                                                       |
| `secrets password`           | Changes the password of the secrets file. Every value is encrypted again, and the old password stops working. |
| `secrets forget`             | Forgets every secret that Circuit remembers for a while.                                                      |

::: warning
Leave out the value of `secrets set` and type it hidden. A value in the command stays in your shell history.
:::

| `secrets password` option | Does                                                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `--1password <reference>` | Reads the password from [1Password](/integrations/1password) from now on, such as `op://Network/Circuit/password`. |
| `--forget-1password`      | Stops reading the password from 1Password. Circuit asks for it again.                                              |
| `--confirm`               | Changes it without asking, to the value of `CIRCUIT_SECRETS_NEW_PASSWORD`.                                         |

## Circuit itself

### `new`

Starts a project. See [Start a project](/guide/install#start-a-project).

```sh
circuit new my-network
```

| Option   | Does                                                 |
| -------- | ---------------------------------------------------- |
| `--full` | Makes a [full install](/guide/install#full-install). |

### `update`

Moves the project to a newer version you pick. Outside a project, updates Circuit itself. See [Updating](/guide/install#updating).

```sh
circuit update
```

| Option      | Does                                       |
| ----------- | ------------------------------------------ |
| `--app`     | Updates Circuit itself, even in a project. |
| `--confirm` | Takes the newest version without asking.   |

### `uninstall`

Removes Circuit from this machine. Your projects stay.

```sh
circuit uninstall
```

| Option      | Does                    |
| ----------- | ----------------------- |
| `--confirm` | Removes without asking. |

### `migrate`

Converts a Circuit 0.x project, with its packages installed, to v1. The new project's `MIGRATION.md` lists what didn't move.

```sh
circuit migrate my-v0-network
```

| Option            | Does                                                                                                                 |
| ----------------- | -------------------------------------------------------------------------------------------------------------------- |
| `--out <folder>`  | An empty folder for the v1 project. Default `<v0-folder>-v1`.                                                        |
| `--config <file>` | The 0.x config file in that folder. Default `circuit.config.ts`.                                                     |
| `--yes`           | Copies the 0.x project's `.env` into the secrets without asking. The password comes from `CIRCUIT_SECRETS_PASSWORD`. |
