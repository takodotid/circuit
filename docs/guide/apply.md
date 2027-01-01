---
description: Edit a device file, read the plan, and send it. This page also tells you how Circuit checks each change, and how it prevents a lockout.
---

# Make a change

1. Edit the device file.
2. Run `circuit validate`. If the command shows an error, correct the error and run the command again.
3. Run `circuit apply <device>`. Circuit reads the device and shows each command of the plan, in the syntax of the vendor.

    ::: warning CAUTION
    Before you continue, read the full plan. The plan removes or resets all configuration that is not in the device file.
    :::

4. If the plan is correct, select **Yes**:

    ```
    ◆ Send these changes to edge-01?
    │ ○ Yes / ● No
    ```

    **No** is the default. If you press Enter accidentally, Circuit does not send the plan.

5. Commit the device file.

`circuit diff <device>` shows the same plan, but does not send it. For the options of the two commands, refer to [the circuit command](/reference/cli#core).

## The plan {#making-the-plan}

When you run `diff` or `apply`, Circuit reads the current configuration of the device and compares it with the device file. The plan is the list of vendor commands that make the device match the file.

If the device is in production, its first plan can remove configuration that you want to keep. Before the first `apply`, refer to [how to start](/guide/faq#start-on-a-device-in-production).

The plan has this sequence:

- **New items and changed items come first.** Each item comes after the items that it uses. For example, the plan creates a VLAN before it adds a port to that VLAN.
- **Removals come last**, in the opposite sequence. For example, the plan removes a port from a VLAN before it removes the VLAN.
- **[Rule lists](/guide/rules#rule-order) change as one unit.** Examples are firewall chains and route policies. The plan adds the new rules before it removes the previous rules, thus the device always has rules.

If the device runs the Link Layer Discovery Protocol (LLDP), Circuit also reads its neighbors. Circuit shows a warning if a cable does not go to the device and the port that `link` gives. This check is not available on EOS.

On Junos, Circuit also shows a warning if the `speed` of a port does not [agree with its module](/reference/junos#modules).

## The path check

If the path to a device is bad, you can lose the connection before the change is complete. Thus `apply` first sends 20 pings to the device. This test runs for approximately 5 seconds:

```
path: 192.0.2.1: 0 of 20 pings had no reply (0%), and the average time is 12 ms
```

`apply` stops if more than 5% of the pings get no reply, or if the average time is more than 300 ms. The cause is frequently on your side, such as a VPN. If you want to send the change on a bad path, add `--force`.

If the device replies to none of the pings, `apply` continues. If you connect through the serial console, there is no path check.

## The dry run

A dry run tests the plan before Circuit changes the device. Not all platforms make this possible:

| Platform     | Dry run                                                                                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| RouterOS     | Circuit compiles each command on the router, but does not run the command. Circuit also checks the protocol of each switch rule.                             |
| VRP          | Circuit loads the plan as a candidate configuration. If the device rejects one line, it discards all the lines.                                              |
| Junos        | Circuit loads the plan into a locked candidate configuration, and runs `commit check`.                                                                       |
| Raisecom ROS | There is no dry run. Circuit sends the commands, and stops at the first command that the device rejects. The commands before it stay active until a restart. |
| FortiOS      | There is no dry run. Circuit sends the commands line by line. If the device rejects a line, Circuit loads the saved configuration again.                     |
| EOS          | Circuit loads the full configuration, and not only the plan, into a configuration session. If the device rejects one line, it discards all the lines.        |

::: warning CAUTION
Before you change a RouterOS router, make sure that the router can restart. RouterOS can reject a command that the dry run accepted. Circuit then loads the backup that it made before the change, and the router restarts.
:::

When the router runs the backup, Circuit deletes the backup file, because the file contains all the credentials. If the router does not run the backup in 5 minutes, Circuit shows the name of the backup file. The next `apply` deletes the file, or you can delete it manually.

## The login check {#not-locking-you-out}

After each change, Circuit logs in to the device again, in a new session. Circuit keeps the change only if it can log in:

| Platform       | How the change becomes active                  | If Circuit cannot log in again                                                                                          |
| -------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `routeros`     | Command by command                             | The device restores the backup automatically after `--rollback` minutes. Circuit makes this backup before the change.   |
| `vrp`          | All at the same time, with `commit`            | Circuit does not save the change. When the device restarts, it runs the saved configuration.                            |
| `raisecom-ros` | Command by command                             | Circuit does not save the change. When the device restarts, it runs the saved configuration.                            |
| `junos`        | All at the same time, with `commit confirmed`  | Circuit rolls back the change. If Circuit cannot do this, the device rolls back the change after `--rollback` minutes.  |
| `fortios`      | Line by line                                   | Circuit loads the saved configuration again. If Circuit cannot do this, the device loads it after `--rollback` minutes. |
| `eos`          | All at the same time, when the session commits | The device rolls back the change after `--rollback` minutes.                                                            |

For a platform with [your own adapter](/guide/adapters#apply-and-its-rollback), the adapter gives the commands of the rollback. If it has no rollback, `circuit apply` stops before it connects, unless you add `--experimental`.

The default for `--rollback` is 10 minutes. If the device resets or closes a login, Circuit tries again, to a maximum of 4 times in 30 seconds.

## The checks after a change {#checking-afterwards}

After Circuit sends the change, `apply` checks that the device continues to run correctly:

| Check         | The check passes if                                                                                                                             | Platforms                                            |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Switch rules  | No switch rule is invalid. Circuit runs this check only if the plan changed a switch rule.                                                      | RouterOS                                             |
| BGP sessions  | Each session that was up before the change is up again in 180 seconds.                                                                          | RouterOS. The other platforms need `--experimental`. |
| Announcements | Each session announces its previous prefixes again. Circuit ignores the prefixes that the device file does not announce there after the change. | RouterOS                                             |

The BGP check is experimental on the other platforms, because it is not tested there on a device with BGP sessions.

**If a check fails, `apply` also fails, but the change stays on the device.** Correct the problem, and run `circuit apply` again.

::: details How each check works

- **Switch rules:** If a rule does not fit in the switch chip, that rule and the next rules have no effect. RouterOS does not show an error for this problem.
- **BGP sessions:** If a session closed because of its prefix limit, first find the cause, and then clear the session. On RouterOS and EOS, Circuit shows the `circuit bgp ... --clear-limit` command for that session.
- **Announcements:** Circuit checks the default route of `send_default_route`. Circuit also checks each prefix of `originated_prefixes` and `aggregates` that the export policy accepts. If the export policy uses the AS path or the RPKI state to accept a prefix, Circuit does not check that prefix.

:::

## SSH keys and passwords

Circuit logs in through SSH, as the user in `connection.user`. If that user has `ssh_keys`, Circuit tries these credentials in sequence:

1. A key in your SSH agent, such as the agent of 1Password or the agent of the system (`SSH_AUTH_SOCK`).
2. The key in `~/.ssh/id_ed25519`, `id_ecdsa`, or `id_rsa`. Its `.pub` file must be in `ssh_keys`, and the key must not have a passphrase.
3. The password of the user.

Some devices, such as EOS, do not accept the password directly, but show a question for it (`keyboard-interactive`). Circuit replies only if the device shows one question and does not show the input. Circuit does not reply to other questions.

Circuit tries only the keys in `ssh_keys`, because some devices lock an account after a small number of failed logins. If the device rejects the key, Circuit shows a warning and uses the password. If your SSH agent waits for your approval, you have 15 seconds.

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

The user can log in with the password or with a key. On RouterOS, Circuit writes `/ip ssh password-authentication=yes` to make this possible.

## Host keys

Before Circuit sends a password or a key, it checks the SSH host key of the device. This check has the same result as `StrictHostKeyChecking accept-new` in OpenSSH. Circuit reads the known keys from `~/.ssh/known_hosts` and `/etc/ssh/ssh_known_hosts`. If you use a console with a jump host, Circuit also checks the key of the jump host.

When Circuit logs in to a device for the first time, it adds the host key to `~/.ssh/known_hosts` and shows this message:

```text
First login to 10.99.0.1: its ED25519 key SHA256:JiA4TR3eOWTrYajJppowRhhBnyWefsh7IYZSuRNttCM was not in ~/.ssh/known_hosts. Circuit added it.
```

At the subsequent logins, Circuit requests only the key types that the file has for that device. If the device sends a key that is not in the file, Circuit stops the login. The key can come from an attacker who uses the address of the device to get the password.

If you replaced the device or installed its software again, its host key is new. Remove the previous key, and then connect again:

```sh
ssh-keygen -R 10.99.0.1
ssh-keygen -R '[10.99.0.1]:2222'   # for SSH on a different port
```

## Prefix sets from a registry

If a prefix set has a `source`, Circuit downloads its prefixes each time you run `diff` or `apply`. In this example, RIPEstat gives all the prefixes that AS34165, the customer Novaram, announces:

```ts
// In routing
prefix_sets: {
    "novaram-v4": { source: { registry: "ripe-stat", query: "AS34165", family: "ipv4" } },
},
```

The plan adds the new prefixes and removes the previous prefixes one by one, thus the list always contains prefixes during the change.

Circuit sends no commands to the device in these conditions:

- RIPEstat does not reply.
- The reply is empty.
- The reply has more than 100,000 prefixes.

To keep the list current, [run `circuit apply` on a schedule](/guide/ci#read-and-change-devices).
