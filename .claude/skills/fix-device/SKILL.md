---
name: fix-device
description: Fix a bug in a Circuit platform adapter. Examples are a plan that does not become empty, a rejected command, a read that is not complete, and an incorrectly rendered field. Use this skill when the owner gives you device output, or an error from `diff` or `apply`. If a plan shows the same change again, also use this skill.
---

# Fix a device bug

## 1. Facts

If you do not have these facts, get them from the owner:

- The platform, the model, and the OS version
- The command and its full output
- The lines of the device for the incorrect part, from `circuit exec <device> '<show command>'`
- The times when you can test on the device.

## 2. Cause

- Read `src/platforms/<platform>/TRAPS.md`.
- If the same change comes back after each apply, the reader and the renderer do not agree. Compare the output of `render()` with the output of the device.
- If the device rejects a command, try the syntax without an apply until you find the correct command (skill `prove-on-device`). The documentation of the vendor is not enough.

## 3. Fix with a test

1. Write a test from the real lines of the device. Run the test, and make sure that it fails.
2. Remove the secrets and the real addresses from the test.
3. Put the test in `test/platforms/<platform>-plan.test.ts`, or in the `*-proofs.test.ts` file of the platform.
4. Fix the bug in `src/platforms/<platform>/`. Keep the syntax of the vendor in that folder.
5. Run `bun run check`. All tests must pass, and the golden files must not change.
6. When the device is available, test the fix on it. Make a plan, apply it, and make a second plan. The second plan must be empty.
7. Add one line to `TRAPS.md`.

## 4. Commit

1. Make a branch from `main`.
2. Put the test, the fix, and `TRAPS.md` in one commit: `fix(platforms): <the fixed behavior>`.
3. Open a pull request.

Make a release only when the owner tells you to make it.
