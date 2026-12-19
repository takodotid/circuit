---
name: prove-on-device
description: Test what a real network device does before Circuit relies on it - try syntax without applying, read and plan against the device, and apply and check that it converges. Use when an adapter change depends on device behavior, or when the owner asks to test on a device.
---

# Test it on a device

## Before

1. Get the owner's OK for this device, now. Say what you'll send and whether it changes anything.
2. Read the platform's `TRAPS.md`.
3. Secrets: `circuit secrets set` in the scratch project. Never print one or write one into the repo.

## Try syntax without applying

- **RouterOS:** `:put [:parse "<command>"]` compiles without running. It misses text inside `rule=`, named actions, and quoted values; check an enum with `/console inspect`.
- **VRP:** lines into the candidate (`system-view`), `display configuration candidate`, then `clear configuration candidate`.
- **Junos:** `configure exclusive`, `load set terminal`, `commit check`, `rollback 0`.
- **FortiOS:** prove under `cfg-save revert`, undo with `execute cfg reload`. Every `next` outside a transaction applies and saves.
- **Raisecom ROS:** applies at once. Spare port only.
- **EOS:** lines into a session (`configure session <name>`), `show session-config diffs`, then `abort`. Never `commit timer` to try syntax: it commits at once.

Never send `?` or Tab on VRP, Raisecom, or EOS.

## Against the device

Make a scratch project outside the repo with the one device file, then:

```bash
cd <scratch>
bun <repo>/src/cli/index.ts diff <device>                     # what apply would send
bun <repo>/src/cli/index.ts apply <device>                    # send it, after a yes
bun <repo>/src/cli/index.ts diff <device>                     # must be empty now
bun <repo>/src/cli/index.ts exec <device> '<show command>'
```

Add `--console` to go through the serial console.

Run Circuit through its CLI. A script that imports Circuit's modules calls `await Remember.load()` (`src/cli/remember.ts`) before it reads a secret; otherwise each run asks 1Password again.

## Proved means

1. The plan shows exactly what you expect.
2. The apply succeeds and the next `diff` is empty. Not empty: the reader and the renderer disagree; fix that first.
3. Each surprise is one line in `TRAPS.md`: what happens, what Circuit does, and the device and version.
4. The device is left as found, or the owner is told what changed.
