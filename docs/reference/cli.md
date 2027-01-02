---
description: The commands of circuit, with their options and output.
---

# The `circuit` command

To see a menu of the commands, run `circuit` without a command. If you do not give a necessary argument, such as the device, most commands show a prompt for it. `nat lookup`, `migrate`, `secrets get`, and `secrets delete` show no prompt, and stop with an error.

| Command                             | Function                                                      |
| ----------------------------------- | ------------------------------------------------------------- |
| [`validate`](#validate)             | Check the full project                                        |
| [`diff`](#diff)                     | Show the changes that `apply` will make to a device           |
| [`apply`](#apply)                   | Make a device match its file                                  |
| [`exec`](#exec)                     | Run read-only commands on a device                            |
| [`bgp`](#bgp)                       | Show the BGP session of each neighbor of a device             |
| [`access-console`](#access-console) | Open the serial console of a device                           |
| [`learn`](#learn)                   | Add the model of a new device to `circuit.ts`                 |
| [`communities`](#communities)       | Print the description of each BGP community                   |
| [`addresses`](#addresses)           | Show the address space that is in use, and that is free       |
| [`nat lookup`](#nat-lookup)         | Find the subscriber of a NAT address and port                 |
| [`sync`](#sync)                     | Update NetBox, LibreNMS, PeeringDB, or Prometheus             |
| [`studio`](#studio)                 | Open Circuit Studio in your browser                           |
| [`rename`](#rename)                 | Rename a device in all files of the project                   |
| [`fmt`](#fmt)                       | Format the spaces and the line breaks                         |
| [`secrets`](#secrets)               | Manage the encrypted secrets of the project                   |
| [`new`](#new)                       | Start a new project                                           |
| [`update`](#update)                 | Select a newer version of Circuit for the project, or the app |
| [`uninstall`](#uninstall)           | Remove Circuit from this computer                             |
| [`migrate`](#migrate)               | Change a Circuit 0.x project into a v1 project                |

- Circuit uses the project of the folder in which you run the command. If that folder has no `circuit.ts`, Circuit uses the nearest folder above it that has one.
- `circuit <command> --help` shows the options of a command. `circuit --version` prints the version of Circuit.
- Without a terminal, Circuit shows no prompts. Refer to [Circuit in CI](/guide/ci).
- For the exit codes, refer to [Exit codes](/guide/ci#exit-codes).

<MenuDiagram />

## Core

### `validate`

This command checks the full project. It does not connect to a device.

```sh
circuit validate
```

| Option           | Function                                                                                                                                                              |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--experimental` | Accept the features with 🧪 in the [feature matrix](/reference/platforms#feature-matrix), and show a warning for each one. Test these features on a lab device first. |

### `diff`

This command reads the device, and shows the changes that `apply` will make. It does not send them. If the device does not match its file, the exit code is 1.

```sh
circuit diff edge-01
```

| Option           | Function                                                                                                                                                                                                            |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--secrets`      | Include all secrets in the plan, as `apply --secrets` does.                                                                                                                                                         |
| `--console`      | Connect through the serial console of the device, not through SSH. If the device has no `connection.host`, Circuit always uses the console, and this option is not necessary.                                       |
| `--experimental` | Accept the features with 🧪, as [`validate`](#validate) does. For a platform with [your own adapter](/guide/adapters#the-plan), Circuit also continues if the device has a line that the adapter does not know.     |
| `--file <path>`  | Compare with a config in this file, and do not connect to the device. This option is only for a device with [your own adapter](/guide/adapters). Circuit removes the secrets of the file as it does for the device. |

### `apply`

This command shows the same plan as `diff`, and sends the changes after you agree. Refer to [Make a change](/guide/apply).

```sh
circuit apply edge-01
circuit apply edge-01 --secrets # after you change a password
```

| Option                 | Function                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--confirm`            | Send the changes without a question.                                                                                                                                                                                                                                                                                                                       |
| `--secrets`            | Also send all secrets. Use this option to change a password, because a device does not show its passwords.                                                                                                                                                                                                                                                 |
| `--rollback <minutes>` | If Circuit cannot log in again, the device removes the changes after this number of minutes. The default is 10 minutes. This option is for RouterOS, Junos, FortiOS, and EOS.                                                                                                                                                                              |
| `--force`              | Send the changes although the [path check](/guide/apply#the-path-check) fails.                                                                                                                                                                                                                                                                             |
| `--console`            | Connect through the serial console, as [`diff`](#diff) does.                                                                                                                                                                                                                                                                                               |
| `--experimental`       | Accept the features with 🧪. On a platform where [the checks after a change](/guide/apply#checking-afterwards) have 🧪, Circuit also runs these checks. For a platform with [your own adapter](/guide/adapters#apply-and-its-rollback), Circuit also continues if the device has a line that the adapter does not know, or if the adapter has no rollback. |

## Utilities

### `exec`

This command runs read-only commands on a device, and prints the output. The output shows `<redacted>`, and not the value of a secret. `circuit execute` is the same command.

```sh
circuit exec edge-01 '/ip route print where dst-address=0.0.0.0/0'
circuit exec edge-01 --file look.txt
circuit exec fw-01 --vdom root 'show firewall DoS-policy'
circuit exec fw-01 --global 'show system np6'
```

| Option                | Function                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------- |
| `--file <path>`       | Also run each line of this file. Circuit ignores empty lines and lines that start with `#`.       |
| `--timeout <seconds>` | The maximum time for each command. The default is 90 seconds.                                     |
| `--vdom <name>`       | Run the commands in this VDOM (virtual domain). This option is for FortiOS.                       |
| `--global`            | Run the commands in `config global`, the settings of the full device. This option is for FortiOS. |
| `--console`           | Connect through the serial console, as [`diff`](#diff) does.                                      |

You cannot use `--vdom` and `--global` together.

Before it connects, Circuit rejects these commands:

- A command that can change the device. Each part of a command must only read. Thus Circuit also rejects a pipe that writes a file, such as `| save` on Junos.
- A command that contains a line break, a tab, or a different control character.

If the device does not complete a command, Circuit does not send the commands after it.

| Platform     | Permitted commands                                                                                                                                                                        |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RouterOS     | `print`, `monitor`, `ping`, `traceroute`, `torch`, `export`, and equivalent commands. You can connect them with `;`, or put them in `:put [...]` and `:foreach`. Write each name in full. |
| VRP          | `display ...`, with filters that only print, such as `\| include`                                                                                                                         |
| Raisecom ROS | `show ...`                                                                                                                                                                                |
| Junos        | `show ...` without `;`, and with pipes that only print, such as `\| match` and `\| display`. You can also use [`show` on the PFE](/reference/junos#commands-for-the-pfe).                 |
| FortiOS      | `show ...`, `get ...`, and the `diagnose` and `execute` commands that only read, such as `execute ping`                                                                                   |
| EOS          | `show ...`, with filters that only print, such as `\| include` and `\| json`                                                                                                              |

With `--vdom` or `--global`, Circuit goes into the VDOM or into `config global`, and goes out of it at the end. Before Circuit goes into a VDOM, it makes sure that the device has that VDOM. If the device does not have the VDOM, `edit` creates a new one.

::: tip Git Bash on Windows
If you use Git Bash, first set `MSYS_NO_PATHCONV=1`. Without this variable, Git Bash changes `/ip ...` into a Windows path.
:::

### `bgp`

This command shows the BGP session of each neighbor. If you do not give a device, Circuit uses the only device with BGP neighbors, or shows a list.

This command is tested on RouterOS. On the other platforms, this command has 🧪. If you use it there, add `--experimental`, and compare the output with the device.

```sh
circuit bgp edge-01
circuit bgp edge-01 --neighbors hurricane --wait # wait until the session is up
circuit bgp edge-01 --log 10                     # also print the BGP log of 10 minutes
```

```
┌────────────────────┬───────┬──────────┬──────────────┬─────────────┬───────────────────────────────────────────┐
│ Neighbor           │ State │ Prefixes │ Uptime       │ Remote      │ Cause                                     │
├────────────────────┼───────┼──────────┼──────────────┼─────────────┼───────────────────────────────────────────┤
│ hurricane-electric │ up    │   987654 │ 1w2d03:04:05 │ 203.0.113.1 │                                           │
│ de-cix-rs-v4       │ DOWN  │        0 │ -            │ 192.0.2.1   │ limit exceeded: more than 100000 prefixes │
└────────────────────┴───────┴──────────┴──────────────┴─────────────┴───────────────────────────────────────────┘
1/2 up
```

| Option                | Function                                                                                                                                                                                                 |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--neighbors <regex>` | Show only the neighbors with a name that matches this regular expression.                                                                                                                                |
| `--wait [count]`      | Read the sessions again at intervals of 15 seconds, until this number of them is up. The default is all sessions that the command shows. If they are not up before the maximum time, the exit code is 1. |
| `--max <seconds>`     | The maximum time for `--wait`. The default is 600 seconds.                                                                                                                                               |
| `--log [minutes]`     | Also print the BGP log of the last minutes. The default is 5 minutes. This option is for RouterOS and EOS.                                                                                               |
| `--clear-limit`       | From the sessions that this command shows, clear those that closed because of their prefix limit. This option is for RouterOS and EOS. You cannot use it together with `--wait`.                         |
| `--experimental`      | Also read a platform on which `circuit bgp` has 🧪 in the [feature matrix](/reference/platforms#feature-matrix).                                                                                         |

::: warning A route leak can close many sessions
Before you use `--clear-limit`, look for a route leak upstream. If the leak continues, the sessions close again.
:::

### `access-console`

This command opens the serial console of a device, and logs in for you. If you give lines, Circuit sends each line and prints the output.

```sh
circuit access-console core-01                           # interactive, Ctrl-] closes it
circuit access-console core-01 'display interface brief' # send one line, and print the output
```

| Option  | Function                                                                  |
| ------- | ------------------------------------------------------------------------- |
| `--raw` | Do not log in, and do not log out. For example, use this for a boot menu. |

You can write a prefix in front of a line:

| Prefix       | Function                                                                                                                                    |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `@wait=N:`   | Send the line, and then wait until the console sends no data for N seconds. The default is 1.5 seconds. Use this prefix for a slow command. |
| `@if=TEXT=>` | Send the line only if the last output ends with TEXT. If you use the two prefixes, put `@if=TEXT=>` first.                                  |

::: warning
Make sure that each line is correct before you send it. Circuit does not check these lines as `exec` does, thus a line can change the device.
:::

### `learn`

This command reads the hardware of a device, and adds its model to `models` in `circuit.ts`. Use it if Circuit does not have the model of your device. Circuit finds the OS of the device. If the OS or its version is not one of the [platforms](/reference/platforms), the command starts [your own adapter](/guide/agents).

```sh
circuit learn 192.0.2.1 --user admin                             # through SSH
circuit learn --console /dev/ttyUSB0 --baud 115200 --user admin  # through a console cable
```

Without an address and without `--console`, Circuit shows a list. Select SSH or the port of the console cable.

```
MikroTik RouterOS 7.24.8, CCR2116-12G-4S+
  ports           10g: 4 (sfp-sfpplus1 to sfp-sfpplus4), 1g: 13 (ether1 to ether13)
  switch chip     98DX3255
  serial console  yes
Add this model to circuit.ts? (Y/n)
```

| Option             | Function                                                                                                                                       |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `--user <name>`    | The user name for the login. Without it, Circuit shows a prompt.                                                                               |
| `--port <port>`    | The SSH port of the device. The default is 22.                                                                                                 |
| `--console <port>` | The console port of your computer, such as `/dev/ttyUSB0`, `/dev/cu.usbserial-10`, or `COM3`.                                                  |
| `--baud <speed>`   | The speed of the console. The default is 115200, which is the default of a MikroTik router. The default of a CHR and of an x86 router is 9600. |

- Circuit runs only commands that read, and does not change the device.
- If the device does not show a clear answer, Circuit stops, and you [write the model manually](/guide/project#a-new-model).
- Circuit shows a prompt for the password, and does not save it.

Circuit reads the ports of each platform from these commands:

| Platform     | Commands                                                          | Limits                                                                                                                                                 |
| ------------ | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| RouterOS     | `/interface ethernet monitor`, `/interface ethernet switch print` | None that we know.                                                                                                                                     |
| VRP          | `display interface brief`                                         | Only CloudEngine switches (CE), without a stack. If a port is divided into more than one port, Circuit stops.                                          |
| Raisecom ROS | `show interface brief`                                            | Only ports with the types `100GE`, `25GE`, and `TGE`.                                                                                                  |
| Junos        | `show chassis hardware`, `show interfaces terse`                  | Only one FPC, with a PIC that shows its ports as `48x10G-6x40G`.                                                                                       |
| FortiOS      | `get system interface physical`, `diagnose npu np6 port-list`     | Only firewalls with NP6 chips. The firewall does not show the speed of its management ports, thus the model has no speeds for them.                    |
| EOS          | `show inventory`, `show interfaces status`                        | A port with a transceiver shows the speed of the transceiver. Thus Circuit must see empty ports of the same type, or you must remove the transceivers. |

We tested this command on the models in [platforms](/reference/platforms).

- On the console, Circuit first closes a session that is open, and logs out at the end. If the router asks for a new password, Circuit does not set one.
- On RouterOS, the name of a port gives its type. The other systems show only the maximum speed. From 40G, Circuit uses `qsfp`, and from 10G, it uses `sfp`. Below 10G, it uses `rj45`. This can be incorrect, for example for a 10G port that is RJ45.
- Compare the types, the numbers, and the speeds with the front of the device, and correct them in `circuit.ts`. If two speeds have the same type and the same numbers, Circuit continues the numbers.
- If a port has a different name on the device, Circuit uses its default name.
- Circuit writes the file only after you agree. The command must run in a terminal.
- If the command cannot read the ports, write the model manually. Refer to [A new model](/guide/project#a-new-model).

For an OS that Circuit does not have, the command does these steps after you agree:

1. It shows prompts for the name of the adapter, the name of the OS, and the password for `enable`.
2. It logs in again, and sends commands such as `show version` and `show running-config`. They only read.
3. It writes the adapter and the output. [Use an AI agent](/guide/agents) shows the files.
4. It shows the AI agents of your computer, and starts the one that you select.

### `share-adapter`

This command writes the text of a GitHub issue with [your own adapter](/guide/adapters) in `.circuit/cache/share/`, and shows the link for a new issue. Circuit does not send the text. Read it first, because all persons can read an issue.

```sh
circuit share-adapter nxos
```

### `communities`

This command prints the description of each BGP community, for a looking glass. If more than one network has [communities](/guide/communities), add the name of the network, such as `circuit communities as64500`.

```sh
circuit communities                # the lines of NLNOG: community,description
circuit communities --format alice # the section [bgp_communities] of Alice-LG
circuit communities --format json  # the JSON of the IETF YANG model
circuit communities > as64500.txt  # write the output in a file
```

| `--format` | Use                                                                                                                                                                                        |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `nlnog`    | The default. This is the file `communities/asNNN.txt` of the NLNOG Looking Glass. bgp.tools also reads this format.                                                                        |
| `alice`    | The section `[bgp_communities]` in the config of Alice-LG.                                                                                                                                 |
| `json`     | The model in [draft-ietf-grow-yang-bgp-communities](https://datatracker.ietf.org/doc/draft-ietf-grow-yang-bgp-communities/). The NLNOG Looking Glass can also read this format from a URL. |

In `nlnog`, `nnn` matches all numbers, and `$0` is the number that it matched. In `alice`, `*` matches all numbers, and `$2` is the third part of the community.

### `addresses`

This command shows the address space that the project uses, and the address space that is free.

```sh
circuit addresses                 # all the address space of your networks
circuit addresses 198.51.100.0/24 # only this prefix
circuit addresses --length 29     # only the free /29 prefixes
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

| Option              | Function                                                                                                                               |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `--length <n>`      | Show only the free prefixes of this length, with a maximum of 16 for each address space. This option has no effect on `--format json`. |
| `--format <format>` | The format of the output: `text`, or `json` for a script. The default is `text`.                                                       |

Your address space is each prefix in `circuit({ prefixes })` and in the `originated_prefixes` of a device. The addresses that are in use, but are not in your address space, come last.

These items are also in use. Circuit shows each one with its device:

- A NAT pool (`to_pool`), and its subscribers (`if.src`).
- The `pool` and the `local_address` of a PPPoE server.
- The pool of the prefixes that a PPPoE or DHCPv6 server delegates.
- The pool that gives a /64 to each PPPoE session.
- The `pool` of an IPsec remote access.
- The `allowed_addresses` of a WireGuard peer.
- The prefix of a static route, if it shares no address with a prefix on an interface. Circuit ignores a default route, and a route that contains your address space.

If a pool is not a prefix, Circuit shows it as a range:

```
198.51.100.0/27  NAT pool for 100.64.0.0/22 on edge-01
100.64.0.2-100.64.63.254  PPPoE pool olt-1 on bng-01
100.64.0.0/22  subscribers of NAT pool 198.51.100.0/27 on edge-01
```

This command reads only the project. It does not show the addresses that a device supplied, such as DHCP leases.

### `nat lookup`

This command finds the subscriber of a pool address and port, or the pool address and the ports of a subscriber. For an abuse report, give the public address and the port. The address must be an IPv4 address.

```sh
circuit nat lookup 198.51.100.7 40000 # the subscriber with this address and port
circuit nat lookup 100.64.0.243       # the pool address and the ports of this subscriber
circuit nat lookup 198.51.100.7       # all subscribers that share this pool address
circuit nat lookup 198.51.100.7 --format json
```

```
edge-01: 198.51.100.7:40000 is 100.64.0.243 (to_pool 198.51.100.0/27, ports 39328-41343)
```

| Option              | Function                                                                         |
| ------------------- | -------------------------------------------------------------------------------- |
| `--format <format>` | The format of the output: `text`, or `json` for a script. The default is `text`. |

::: warning The answer is for the config in your files
If the abuse report is about a previous day, check out the commit of that day. Circuit reads the project, and not the device, thus the current files can give the incorrect subscriber. To find the commit, run `git log --until=<date>`.
:::

| Argument                               | Output                                                                                 |
| -------------------------------------- | -------------------------------------------------------------------------------------- |
| A pool address and a port              | The subscriber, from each device with a source NAT `to_pool` that contains the address |
| The address of a subscriber (`if.src`) | The pool address of the subscriber, and its block of ports                             |
| A pool address without a port          | The subscribers of the address: a maximum of 64 in `text`, and all of them in `json`   |

If Circuit finds no subscriber, it shows the cause, and the exit code is 1:

- If the port is less than 1024, or is after the last block, no block contains it.
- If the address is not in a pool, Circuit shows the pools of the project.
- If the pool is `dynamic`, only the log on the device shows the subscriber of each block.

For the NAT rules, refer to [Shared addresses](/guide/rules#shared-addresses).

### `sync`

This command updates NetBox, LibreNMS, PeeringDB, or Prometheus from the project. Refer to [Integrations](/integrations/).

```sh
circuit sync netbox             # show the changes, and send them after you agree
circuit sync librenms --confirm # send the changes without a question
```

The target is `netbox`, `librenms`, `peeringdb`, or `prometheus`. The network must have this target in `integrations`, in `circuit.ts`.

| Option      | Function                             |
| ----------- | ------------------------------------ |
| `--confirm` | Send the changes without a question. |

### `studio`

This command opens the project in Circuit Studio, in your browser. For the options, refer to [Studio](/studio/#start-it).

```sh
circuit studio
```

### `rename`

This command renames a device in all files of the project.

```sh
circuit rename edge-01 edge-02
```

1. If the file has the name of the device, Circuit shows a question about `edge-01.ts`. If you agree, Circuit also renames the file, and corrects the imports of the file.
2. Circuit shows each line with the full string `"edge-01"`, such as the `name` of the device and the links to the device.
3. Circuit shows the lines that have `edge-01` in other text. An example is a description. If these lines refer to the device, change them manually.
4. Circuit writes the changes after you agree.

| Option      | Function                                                                                             |
| ----------- | ---------------------------------------------------------------------------------------------------- |
| `--file`    | Also rename the file of the device. Without a terminal, Circuit renames the file only with `--file`. |
| `--no-file` | Keep the name of the file.                                                                           |
| `--confirm` | Write the changes without a question.                                                                |

After the rename, run `circuit validate`, and then `circuit apply edge-02`. The hostname on the device does not change until you run `apply`.

### `renumber`

From version 1.15, the name of a port has its type and the number that the real device shows, such as `sfp-25`. This command changes the port names in the files of a project from before version 1.15:

```sh
circuit renumber
```

```
sites/pop-2/edge-02.ts:21
  - "25g-1": { description: "Hurricane Electric" },
  + "sfp-1": { description: "Hurricane Electric" },
Change 12 line(s) in 3 file(s)? Each name then selects the same port as before. (y/N)
```

1. Circuit changes a copy of the project, and makes sure that each name selects the same port as before. If it cannot change all the names, it does not change a file, and shows the devices.
2. Circuit shows each line, and writes the files after you agree.
3. Circuit writes `.circuit/port-numbers`, which records that the project has the new names. Commit this file with the other changes.

If a folder of the project contains a different Circuit project, Circuit does not change the files of that project, and shows its folder. Run `circuit renumber` in that folder too.

The project can import a file from outside its folder, such as a library that two projects share. Circuit reads that file, but does not change it. If that file has port names, change them manually.

| Option      | Function                              |
| ----------- | ------------------------------------- |
| `--confirm` | Write the changes without a question. |

Refer to [The port names of version 1.15](/guide/install#port-names).

### `fmt`

This command formats the spaces and the line breaks in the `.ts` files of the project. It changes no other text.

```sh
circuit fmt                          # all .ts files of the project
circuit fmt sites/fra-1/edge-01.ts   # only this file
circuit fmt --check                  # change no file, and fail if a format is incorrect
```

`circuit fmt` and the Prettier extension of VS Code get the style from `.editorconfig`. In a new project, the style is 4 spaces, a maximum of 140 characters on a line, and LF line endings. If you add a `.prettierrc.json`, its settings replace the settings of `.editorconfig`.

## Secrets

The `secrets` commands use the file `.circuit/secrets`. To use a different file in the project, add `--file <path>`. `secrets forget` uses no file. `circuit secret` is the same command. Refer to [Secrets](/guide/secrets).

| Command                      | Function                                                                                                                                |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `secrets`                    | Open the secrets in an editor. Without a terminal, this command is the same as `secrets list`.                                          |
| `secrets edit`               | Open all secrets, decrypted, in an editor in the terminal.                                                                              |
| `secrets list`               | Show the name of each secret and its storage, but not its value. Also show the secrets that the config uses but the file does not have. |
| `secrets get <name>`         | Decrypt one secret, and print it.                                                                                                       |
| `secrets set [name] [value]` | Add or change a secret. If the value is an `op://` reference, the secret stays in 1Password.                                            |
| `secrets delete <name>`      | Delete a secret. With `--confirm`, Circuit does not show a question.                                                                    |
| `secrets encrypt`            | Encrypt each value in the file that is not encrypted.                                                                                   |
| `secrets password`           | Change the password of the secrets file. Circuit encrypts all values again, and the previous password does not open the file.           |
| `secrets forget`             | Remove all secrets that Circuit [keeps in memory](/guide/secrets#remembering-for-a-while).                                              |

The name of a secret contains only letters, digits, and `_`. The first character is not a digit.

::: warning
Do not write the value in the `secrets set` command, because the shell keeps the command in its history. Without a value in the command, Circuit shows a prompt, and the prompt does not show the value.
:::

| `secrets password` option | Function                                                                                                                                                                            |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--1password <reference>` | Read the password from this [1Password](/integrations/1password) reference, such as `op://Network/Circuit/password`.                                                                |
| `--forget-1password`      | Do not read the password from 1Password. After this, Circuit shows a prompt for the password.                                                                                       |
| `--confirm`               | Change the password without a question. Without a terminal, the new password comes from `CIRCUIT_SECRETS_NEW_PASSWORD`. In a terminal, Circuit shows a prompt for the new password. |

## The Circuit program

### `new`

This command starts a new project. Refer to [Start a project](/guide/install#start-a-project).

```sh
circuit new my-network
```

| Option   | Function                                                                                            |
| -------- | --------------------------------------------------------------------------------------------------- |
| `--full` | Install Circuit as a package in the project. This is a [full install](/guide/install#full-install). |

### `update`

This command shows the newer versions of Circuit, and changes the project to the version that you select. If the folder has no project, this command updates the app. `circuit upgrade` is the same command. Refer to [Update](/guide/install#updating).

```sh
circuit update              # show a list of the newer versions
circuit update 1.10.0       # change the project to this version, which can also be older
circuit update --latest     # change the project to the latest version immediately
circuit update --app        # update the app
```

| Option      | Function                                                                                    |
| ----------- | ------------------------------------------------------------------------------------------- |
| `--app`     | Update the installed app, not the project.                                                  |
| `--latest`  | Update to the latest version without a question, also if it is less than 24 hours old.      |
| `--confirm` | Update to the [recommended version](/guide/install#recommended-version) without a question. |

### `uninstall`

This command removes Circuit from this computer. It does not remove your projects. Refer to [Uninstall](/guide/install#uninstall).

```sh
circuit uninstall
```

| Option      | Function                           |
| ----------- | ---------------------------------- |
| `--confirm` | Remove Circuit without a question. |

### `migrate`

This command changes a Circuit 0.x project into a v1 project. Before you run it, install the packages of the 0.x project. In the new project, the file `MIGRATION.md` shows the tasks that you must do manually.

```sh
circuit migrate my-v0-network
```

| Option            | Function                                                                                                                                                                                                                   |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--out <folder>`  | An empty folder for the v1 project. The default is `<v0-folder>-v1`.                                                                                                                                                       |
| `--config <file>` | The name of the 0.x config file in `<v0-folder>`. The default is `circuit.config.ts`.                                                                                                                                      |
| `--yes`           | Without a question, put a copy of the `.env` file of the 0.x project in the secrets. The password comes from `CIRCUIT_SECRETS_PASSWORD`. If this variable is not set, Circuit shows a prompt for a password in a terminal. |

## Environment variables

| Variable                       | Function                                                                                                                                 |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `CIRCUIT_SECRETS_PASSWORD`     | The password of the secrets file, or its `op://` reference. Refer to [Secrets](/guide/secrets#how-it-works).                             |
| `CIRCUIT_SECRETS_NEW_PASSWORD` | The new password for [`secrets password --confirm`](#secrets) without a terminal.                                                        |
| The name of a secret           | The value of that secret, or its `op://` reference. Circuit uses it, and [not the value in the secrets file](/guide/secrets#other-ways). |
| `SSH_AUTH_SOCK`                | The SSH agent that has your [keys](/guide/apply#ssh-keys-and-passwords).                                                                 |
| `NO_COLOR`                     | If this variable has a value, Circuit prints no colors.                                                                                  |

The installer has [different variables](/guide/install#installer-options).
