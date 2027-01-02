---
name: circuit-adapter
description: Write an adapter for the OS of a network device in a Circuit project (`circuit.ts`). Use this skill when Circuit does not have the OS. Also use it when an adapter in `adapters/` is not complete.
---

# Write an adapter for Circuit

Circuit reads one TypeScript file for each network device, and makes the device agree with the file. An adapter lets Circuit use an OS that it does not have. The adapter is in the project of the user, in `adapters/<name>/index.ts`.

## Rules

- Do not connect to the device. Do not run `circuit apply`, `circuit exec`, or `circuit diff` without `--file`. The user runs these commands.
- Do not ask for a password, and do not write one in a file.
- Write only a command that you know. Use the output of the device and the official documentation of the vendor. If you do not know the behavior of a command, tell the user.

## Before you start

1. Read <https://circuit.tako.id/guide/adapters>. It shows all fields of an adapter.
2. Read the example <https://github.com/takodotid/circuit/tree/main/examples/route-server>. It is a full adapter for FRRouting.
3. Read `circuit.ts`, and the adapter that `circuit learn` made in `adapters/<name>/index.ts`.
4. Read the output of the device in `.circuit/cache/learn/<name>/`. Each file contains the output of one command. Circuit wrote `<redacted>` in the position of each secret that it found. If you find a secret that is not redacted, stop and tell the user.

The types of the language are in `.circuit/types/` or in `node_modules/@takodotid/circuit/src/config/`. The list of all fields is at <https://circuit.tako.id/reference/fields/device>.

## Write the adapter

1. **`models`**: write the model of the device, the number of ports of each type (`rj45`, `sfp`, `qsfp`, `mgmt`), their names on the device, and their speeds. Read them from the output. Do not use the speed of a transceiver as the speed of its port.
2. **`cli`**: compare each pattern with the output. `identify.answer` must agree with the version, because a different version can have a different syntax.
3. **`secrets`**: write a pattern for each line that can contain a secret, and not only for the lines in the output. Use the documentation of the vendor to find them.
4. **The file of the device**: write `sites/<site>/<device>.ts` with the config of the output, in the language of Circuit. If the project does not have the device, ask the user for its name and its site. Write `secret("NAME")` for each secret.
5. **`render`**: make the config from the fields of the device. Read only the fields that you write in the config. If the language does not have a function, add a key to `keys`.
6. **`plan`**: write the lines that are not config in `ignore`, and the lines that Circuit can remove in `known`. Put a line in `known` only if `render` can make it.
7. **`apply`**: read how the device can load its previous config after a time, in the documentation of the vendor. Write these commands in `rollback`. If the OS does not have this function, do not write `rollback`, and tell the user.

Divide a long adapter into files, such as `adapters/<name>/bgp.ts`.

## Test the adapter

1. Run `circuit validate`, and correct all errors.
2. Run `circuit diff <device> --file .circuit/cache/learn/<name>/<config>.txt`. Circuit compares the file of the device with the saved config, and does not connect to the device.
3. Continue until the plan is empty. Do not remove a line from the saved config. Do not put a line of config in `ignore` to make the plan empty.
4. Change one value in the file of the device, such as a description. Run the command again, and compare each command in the plan with the documentation of the vendor. Then put the value back.
5. Do step 4 again for a new block and for a block that you remove.

## At the end

Tell the user:

- The functions that the adapter has, and the functions that it does not have.
- The commands that you did not find in the output or in the documentation.
- The next steps of the user: `circuit diff <device>` on the device, and then `circuit apply <device>` on a lab device.
- `circuit share-adapter <name>` writes the text of an issue. With it, the maintainers of Circuit can add the OS or a missing function.
