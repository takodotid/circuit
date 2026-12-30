---
description: Short answers to the first questions of new users.
---

# Questions and answers

## Start on a device in production

The first plan removes all the configuration that is not in the device file. Thus write the current configuration in the file before the first `apply`:

1. Run `circuit exec` with a command that shows the configuration of the device, such as `/export` on RouterOS.
2. Write all the configuration that must stay in the device file.
3. Run `circuit diff <device>`. If the plan shows a change that you do not want, correct the file and run the command again.

    ::: warning CAUTION
    Before you continue, make sure that the plan has only the changes that you want. The device loses each configuration line that the plan removes.
    :::

4. Run `circuit apply <device>`.

## How much TypeScript you need

You do not need much TypeScript. A project contains only data, and your editor completes the fields. If you write checks or functions in `lib/`, you need some TypeScript.

## Configuration that the device makes

Circuit removes the configuration that is not in the device file. However, it does not remove the items that the device makes automatically, such as the dynamic fasttrack rule on RouterOS.

## More than one AS number

- **If some routers use a different AS**, set `routing.bgp.asn` on those routers.
- **If you have networks with different prefixes and communities**, write one `circuit()` for each network in `circuit.ts`. Refer to [The network](/guide/project#the-network).
- **If different teams manage the networks**, use one repository for each network. Each team then has a different history, different secrets, and different access permissions.

## Rename a device

1. Run `circuit rename <device> <new-name>`.
2. Run `circuit apply <new-name>`. The device gets its new hostname.

For the details of the command, refer to [rename](/reference/cli#rename).

## Rename a site

1. In `circuit.ts`, change the name of the site in `sites`.
2. In each device of the site, change `site`. The editor shows an error in each device that has the previous name.
3. In `sites/`, rename the folder of the site, and correct each import from that folder.
4. If you use NetBox or LibreNMS, run `circuit sync` again.

The configuration of the devices does not change.

## Other programs that Circuit uses

Circuit needs no other program, but some features do:

| Program                | Feature that needs the program                                                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `ssh-keygen` (OpenSSH) | The install command, which checks the signature of the download.                                                                            |
| `git`                  | The [commit check](/guide/secrets#the-commit-check), and the history in Studio.                                                             |
| `op` (1Password CLI)   | Secrets and passwords in [1Password](/integrations/1password).                                                                              |
| `cloudflared`          | A console jump host behind a Cloudflare Tunnel.                                                                                             |
| `python3`              | A serial console on Linux or macOS. The computer with the console cable needs the program. This computer is the jump host or your computer. |
| Bun                    | A [full install](/guide/install#full-install).                                                                                              |
