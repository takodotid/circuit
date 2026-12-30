---
name: prove-on-device
description: Test the behavior of a real network device before Circuit uses that behavior. Try the syntax without an apply, compare the plan with the device, and check that the plan is empty after an apply. Before you change an adapter because of device behavior, use this skill. If the owner tells you to test on a device, also use it.
---

# Test on a device

## Before the test

1. Tell the owner which commands you will send, and which commands change the device.
2. Get the approval of the owner for this device and this test.
3. Read the `TRAPS.md` file of the platform.
4. Set the secrets with `circuit secrets set` in the scratch project.

Do not print a secret. Do not write a secret into the repo.

## Try the syntax without an apply

- **RouterOS:** `:put [:parse "<command>"]` compiles the command and does not run it. It does not find errors in the text of `rule=`, in the names of actions, and in values with quotation marks. To check the permitted values of a parameter, use `/console inspect`.
- **VRP.** Put the lines in the candidate (`system-view`). Run `display configuration candidate`, and then `clear configuration candidate`.
- **Junos.** Run `configure exclusive`, `load set terminal`, `commit check`, and `rollback 0`.
- **FortiOS.** First, set `cfg-save revert`. To undo the change, run `execute cfg reload`. With `cfg-save automatic`, each `next` that is not in a transaction applies and saves the change.
- **Raisecom ROS.** The device applies a command immediately. Use only a port that the network does not use.
- **EOS.** Put the lines in a session (`configure session <name>`). Run `show session-config diffs`, and then `abort`. Do not use `commit timer` to try syntax, because it commits immediately.

Do not send `?` or a tab character to VRP, Raisecom, or EOS.

## Test the change

Make a scratch project in a folder that is not in the repo. Of the device files, put only the file of this device in it. Then run:

```bash
cd <scratch>
bun <repo>/src/cli/index.ts diff <device>                     # shows the commands that apply will send
bun <repo>/src/cli/index.ts apply <device>                    # sends them after a "yes"
bun <repo>/src/cli/index.ts diff <device>                     # must be empty
bun <repo>/src/cli/index.ts exec <device> '<show command>'
```

To connect through the serial console, add `--console`.

Run Circuit through its CLI. If a script imports the modules of Circuit, call `await Remember.load()` (`src/cli/remember.ts`) before the script reads a secret. Without this call, 1Password shows its prompt for each run.

## The result

The test passes when these conditions are true:

1. The plan shows only the correct commands.
2. The apply finishes, and the next `diff` is empty. If the `diff` is not empty, the reader and the renderer do not agree. Fix the adapter, and test again.
3. `TRAPS.md` has one line for each unusual behavior: the behavior, how Circuit adapts to it, the device, and the version.
4. The device has its initial config, or you told the owner about each change.
