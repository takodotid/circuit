---
description: Edit a device's file, read the plan, and send it. What Circuit checks before and after, and how it keeps you from locking yourself out.
---

# Make a change

1. Edit the device's file.
2. Run `circuit validate`, and fix every error.
3. Run `circuit apply <device>`. Circuit reads the device and prints every command it would send, in the vendor's own language.
4. Read the plan. Then answer:

    ```
    ◆ Send these changes to edge-01?
    │ ○ Yes / ● No
    ```

    **No** is the default, so a stray Enter sends nothing.

5. Commit the file.

`circuit diff <device>` shows the same plan and sends nothing. Their options are in [the circuit command](/reference/cli#core).

## Making the plan

Each time you run `diff` or `apply`, Circuit turns the file into the vendor's commands and reads what the device runs now. **The plan removes or resets anything on the device that the file doesn't have.** For a device already in production, see [how to start](/guide/faq#start-on-a-device-in-production).

- **New and changed things go first**, in the order they depend on each other. A VLAN is made before a port joins it.
- **Removals go last**, in reverse order. A port leaves a VLAN before the VLAN goes.
- **Ordered lists**, such as firewall chains and route policies, are swapped whole. The new rules go in before the old ones come out, so there is never a moment with no rules.

If the device runs LLDP, Circuit also reads its neighbors, and warns you if a cable isn't where `link` says. On Junos, it also warns you if a port's `speed` doesn't [fit its module](/reference/junos#modules).

## The path check

A change sent over a bad link can cut the device off halfway. So `apply` first pings the device 20 times, for about 5 seconds:

```
path: 192.0.2.1: 0 of 20 pings lost (0%), 12 ms on average
```

`apply` stops if more than 5% are lost, or if the average is over 300 ms. Often the problem is on your side, such as a VPN. `--force` sends anyway.

A device that never answers ping is not blocked.

## The dry run

Before it changes anything, Circuit tests the plan where the platform allows it:

| Platform     | Dry run                                                                                                           |
| ------------ | ----------------------------------------------------------------------------------------------------------------- |
| RouterOS     | Compiles every command without running it, and checks a switch rule's protocol.                                   |
| VRP          | Loads the plan as a candidate config. If one line is refused, nothing is kept.                                    |
| Junos        | Loads the plan into a locked candidate and runs `commit check`.                                                   |
| Raisecom ROS | None. Runs each command and stops at the first one refused.                                                       |
| FortiOS      | None. Runs each line. If one is refused, it reloads the saved config.                                             |
| EOS          | Loads the whole config, not only the plan, into a configuration session. If one line is refused, nothing is kept. |

::: warning RouterOS may restart
A command can pass the dry run and still be refused when it runs. Circuit then loads the backup it made first, which restarts the router. Once the router runs it again, Circuit removes the backup, as it holds every credential.
:::

## Not locking you out

After every change, Circuit logs in again in a new session. The change stays only if that works.

| Platform       | Change goes live                | If Circuit can't log back in                                                               |
| -------------- | ------------------------------- | ------------------------------------------------------------------------------------------ |
| `routeros`     | command by command              | A backup is made first. The device restores it by itself after `--rollback` minutes.       |
| `vrp`          | all at once, `commit`           | Nothing was saved. A restart brings back the saved config.                                 |
| `raisecom-ros` | command by command              | Nothing was saved. A restart brings back the saved config.                                 |
| `junos`        | all at once, `commit confirmed` | Circuit rolls back. If it can't, the device does after `--rollback` minutes.               |
| `fortios`      | line by line                    | Circuit reloads the saved config. If it can't, the device does after `--rollback` minutes. |
| `eos`          | all at once, a session's commit | The device rolls back after `--rollback` minutes.                                          |

`--rollback` is 10 minutes unless you change it. If the device resets or closes a login, Circuit tries up to 4 times in 30 seconds.

## Checking afterwards

After it sends, `apply` checks that the device still works:

| Check         | Passes when                                                                              | Platforms                               |
| ------------- | ---------------------------------------------------------------------------------------- | --------------------------------------- |
| Switch rules  | No switch rule is invalid. Checked if the plan changed one.                              | RouterOS                                |
| BGP sessions  | Every session that was up before is up again within 180 seconds.                         | RouterOS. Others with `--experimental`. |
| Announcements | Each session announces again what it did before, if the config still announces it there. | RouterOS                                |

On the other platforms, the BGP check is not tested on a device with BGP sessions yet.

**If a check fails, `apply` fails, but the change stays on the device.** Fix the problem and apply again.

::: details What each check looks at

- **Switch rules:** a rule that doesn't fit the switch chip stops working without a word, and so does every rule after it.
- **BGP sessions:** if one closed on its prefix limit, Circuit tells you to clear it once you know why. On RouterOS and EOS it prints the `circuit bgp ... --clear-limit` command for it.
- **Announcements:** Circuit checks a default route with `send_default_route`, and each prefix of `originated_prefixes` that the export policy accepts. It doesn't check a prefix that the export decides by its AS path or RPKI state.

:::

## SSH keys and passwords

Circuit logs in over SSH as `connection.user`. If that user has `ssh_keys`, Circuit tries them in this order:

1. A key in your SSH agent, such as 1Password's or the system's (`SSH_AUTH_SOCK`).
2. `~/.ssh/id_ed25519`, `id_ecdsa`, or `id_rsa`, if its `.pub` file is in `ssh_keys` and it has no passphrase.
3. The user's password. If the device doesn't take it directly but asks for it (`keyboard-interactive`), as EOS does, Circuit answers one hidden question for the password, and no other.

Circuit offers only the keys in `ssh_keys`, because some devices lock an account after a few failed tries. If the device refuses the key, Circuit warns you and uses the password.

```ts
system: {
    users: {
        netops: {
            role: "admin",
            password: secret("NETOPS_PASSWORD"),
            ssh_keys: ["ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGFuIGV4YW1wbGUga2V5LCBuZXZlciBhIHJlYWwgb25l alice@laptop"],
        },
    },
},
```

The password keeps working beside the keys. On RouterOS, Circuit writes `/ip ssh password-authentication=yes` for that.

## Host keys

Before it sends a password or a key, Circuit checks the device's SSH host key, as OpenSSH does with `StrictHostKeyChecking accept-new`. It reads `~/.ssh/known_hosts` and `/etc/ssh/ssh_known_hosts`, and checks a console's jump host the same way.

The first login to a device adds its key to `~/.ssh/known_hosts` and says so:

```text
First login to 10.99.0.1: its ED25519 key SHA256:JiA4TR3eOWTrYajJppowRhhBnyWefsh7IYZSuRNttCM is now in ~/.ssh/known_hosts.
```

After that, Circuit asks the device only for the key types known for it, and refuses a key that matches none of them. Someone may be in the middle, posing as the device to take the password.

If you replaced or reinstalled the device, remove its old key and connect again:

```sh
ssh-keygen -R 10.99.0.1
ssh-keygen -R '[10.99.0.1]:2222'   # for SSH on another port
```

## Prefix sets from a registry

Circuit fetches a prefix set with a `source` each time you run `diff` or `apply`. This one holds every prefix that the customer Novaram, AS34165, announces, from RIPEstat:

```ts
// In routing
prefix_sets: {
    "novaram-v4": { source: { registry: "ripe-stat", query: "AS34165", family: "ipv4" } },
},
```

The plan adds new prefixes and removes old ones one by one, so the list is never empty on the way. Circuit sends nothing if the answer is empty, fails, or has more than 100,000 prefixes. To keep the list current, [apply on a schedule](/guide/ci#read-and-change-devices).
