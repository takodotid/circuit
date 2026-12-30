---
description: Validate each push, find differences on a schedule, and apply a change from a workflow without a terminal.
---

# Run in CI

## Check each push

This GitHub Actions workflow checks each push. Write it in `.github/workflows/circuit.yml`:

```yaml
name: circuit
on: [push, pull_request]

jobs:
    check:
        runs-on: ubuntu-latest
        steps:
            - uses: actions/checkout@v7
            - name: Install Circuit
              run: |
                  curl -fsSL https://circuit.tako.id/install | CIRCUIT_NO_SETUP=1 sh
                  echo "$HOME/.local/bin" >> "$GITHUB_PATH"
            - run: circuit validate
            - run: circuit fmt --check
```

`CIRCUIT_NO_SETUP=1` installs Circuit, but does not configure the project for an editor. `validate` and `fmt` read only the project, thus they do not need a password or a device.

## Without a terminal

- **Circuit does not show questions.** If a command needs your approval, it stops and makes no changes. To give your approval, add `--confirm` to `apply`, `sync`, `rename`, `update`, `uninstall`, `secrets delete`, or `secrets password`.
- **Circuit downloads the version that the project uses.** In a terminal, Circuit shows a question before this download.
- **Circuit stops if its version has a security problem.** The message gives the versions that correct the problem. In a terminal, run `circuit update` to move the project to one of them, and commit `.circuit/version`.

## Read and change devices

`diff`, `apply`, `exec`, and `bgp` log in to the devices through SSH. The workflow needs these items:

1. **A connection to the devices.** For example, use a self-hosted runner in your management network.
2. **The password of your secrets file.** Add it to the secrets of your CI, and give it to the step as `CIRCUIT_SECRETS_PASSWORD`.
3. **The [host keys](/guide/apply#host-keys) of the devices**, in `~/.ssh/known_hosts`. A self-hosted runner keeps this file between runs.

`sync` also needs the password if it uses an encrypted secret, such as the token of the target.

If each run starts on an empty runner, the runner does not know the host keys. Keep a `known_hosts` file in the repository.

::: warning CAUTION
Before Circuit logs in to a device, write the `known_hosts` file to the runner. Without this file, Circuit accepts all host keys at the first login, and an attacker can get the password of the device.
:::

```sh
mkdir -p ~/.ssh && cat known_hosts >> ~/.ssh/known_hosts
```

This workflow applies `edge-01` each night at 03:00 UTC, which keeps the [prefix sets from a registry](/guide/apply#prefix-sets-from-a-registry) current. Write it in `.github/workflows/apply.yml`:

```yaml
name: apply
on:
    schedule:
        - cron: "0 3 * * *"

jobs:
    apply:
        runs-on: self-hosted
        steps:
            - uses: actions/checkout@v7
            - name: Install Circuit
              run: |
                  curl -fsSL https://circuit.tako.id/install | CIRCUIT_NO_SETUP=1 sh
                  echo "$HOME/.local/bin" >> "$GITHUB_PATH"
            - run: circuit apply edge-01 --confirm
              env:
                  CIRCUIT_SECRETS_PASSWORD: ${{ secrets.CIRCUIT_SECRETS_PASSWORD }}
```

If you want to find differences but not change the device, replace the `circuit apply` command with `circuit diff edge-01`. The workflow fails if the device does not match its file.

If you keep the password in 1Password, set `CIRCUIT_SECRETS_PASSWORD` to its `op://` reference. The workflow then also needs the 1Password CLI and a service account. Refer to [1Password](/integrations/1password).

## Exit codes

If a command finds no problem, its exit code is 0. The exit code is 1 in these conditions:

| Command                              | Condition for exit code 1                                                                                                                                                                         |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `circuit validate`                   | The project has an error.                                                                                                                                                                         |
| `circuit fmt --check`                | The format of a file is not correct.                                                                                                                                                              |
| `circuit diff <device>`              | The device does not match its file.                                                                                                                                                               |
| `circuit apply <device>`             | The plan has changes, but `--confirm` is missing. The exit code is also 1 if the [path check](/guide/apply#the-path-check) or a [check after the change](/guide/apply#checking-afterwards) fails. |
| `circuit sync <target>`              | The other system is different from the project, but `--confirm` is missing. The exit code is also 1 if the system is different after the sync.                                                    |
| `circuit bgp <device> --wait`        | The sessions are not up before the time limit.                                                                                                                                                    |
| `circuit bgp <device> --clear-limit` | The command finds no session that closed on its prefix limit.                                                                                                                                     |
| `circuit exec <device>`              | The device does not reply to a command.                                                                                                                                                           |
| `circuit nat lookup <address>`       | The command finds no subscriber.                                                                                                                                                                  |

If a command stops because of an error, its exit code is also 1. For example, Circuit possibly cannot connect to the device. If you press Ctrl+C or Esc at a question, the exit code is 130.
