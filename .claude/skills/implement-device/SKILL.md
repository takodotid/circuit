---
name: implement-device
description: Add a device to Circuit - a new operating system (a platform adapter in src/platforms/) or a new hardware model of a platform that Circuit has. Use when the owner tells you to add or implement a device, an OS, a vendor, a model, or a platform.
---

# Implement a device

- **A new model of a platform that Circuit has:** only its ports and its panel change. Refer to "New model".
- **A new OS, or a version with different commands:** this is a new platform. Refer to "New platform".

## Get this data first, in one message

1. The vendor, the OS, the accurate version, and the hardware model.
2. The ports: the quantity of each type (`rj45`, `sfp`, `qsfp`, `mgmt`), all speeds of each port, their names in the OS, and the first number (0 or 1).
3. The connection to the device in the lab: its SSH address and user, or its serial console and baud rate.
4. The limits of a test: if you can stop or reset the device, and which port is not in use.
5. The features that are necessary first. All other features go in `unsupported()`.

## New model

1. Add the model to `src/platforms/<platform>/models.ts`. Copy the shape of a model that is there. In `ports`, write the numbers that the real device shows, such as `{ from: 0, to: 47 }`. In `speeds`, write only the speeds that a source shows, and write the source in `TRAPS.md`. If a real device showed a limit below the limit of the datasheet, add it to `limits`.
2. Run `bun run typecheck`. If a device uses a port that the model does not have, the editor must show an error.
3. Add its panel to `src/platforms/<platform>/panels.ts`: its dimensions and the position of each socket, in millimeters. Add the color of the metal in the photo. If the side has a logo, add the logo and its position. The vendor files are in `src/platforms/logos.ts`.
    - Write the text that the device shows at each socket in `label`, such as `C{n}`. `{n}` is the number in the port name.
    - Get them from the hardware guide, the drawings, or the photos of the vendor. Add the URL of each source to `sources`.
    - If no source shows a dimension or a port number, do not add it, and tell the owner.
4. Run `bun test test/platforms/panels.test.ts`. Then compare the drawing in Studio with the photo.
5. Read the ports on the device (skill `prove-on-device`).

## New platform

First read `src/platforms/platform.ts`, which is the contract. Then read the adapter with syntax that is almost the same:

- `routeros` for commands.
- `junos` for `set` lines.
- `vrp` and `raisecom-ros` for blocks with indentation (`LineDiff`).
- `fortios` for `config` and `edit` blocks.

Then do these steps. After each step, `bun run check` must pass.

1. Write `models.ts` and add it to `MODELS` in `src/config/models.ts`. Write `panels.ts` and add it to `PANELS` in `src/platforms/panels.ts`. Refer to "New model".
2. Write `index.ts` with `class <Name> extends Platform` (`name`, `os`, `extension`, and `console` if the device has one). Add it to `src/platforms/index.ts`. The name of each other class is `<Name><Task>`.
3. Write `unsupported()` first. It gives each field of the model that the platform cannot have. Do not ignore a field in `render()`.
4. Write `render()`. It makes the full config, with secrets as `Secrets.marker()`, in the format that the device prints.
5. Write `read()`. It logs in, checks the version, and reads the config. It removes secrets and the lines that the device added.
6. Write `plan()`: `show` is for the reviewer, `send` is for the device, and `problems` has the lines that cannot converge.
7. Write `apply()`. The change must not lock a person out: use a commit with a confirmation, a timer, or a backup. The change becomes permanent only after a new login is successful.
8. Write the tests: plans in `test/platforms/<platform>-plan.test.ts`, and a session test with `test/platforms/fake-ssh.ts`.
9. Test the adapter on the device: read, plan, apply, and a second plan that is empty. Write unusual behavior in `TRAPS.md`.
10. Write the documentation: the platforms page and the feature table in `docs/`, and `README.md`.

## Commit

Commit on a branch from `main`: `feat(platforms): add <OS> on the <model>`. Open a pull request. Do not make a release.
