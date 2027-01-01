---
description: Write an adapter in your project, for an operating system that Circuit does not have.
---

# Your own adapter

Circuit has an adapter for each OS in the table of [platforms](/reference/platforms). If your device has a different OS, you can write an adapter in your project. You do not wait for a release of Circuit.

If Circuit has the OS, but not the model, you do not need an adapter. Refer to [A new model](/guide/project#a-new-model).

::: info
At this time, an adapter of a project can use `circuit validate`, `circuit diff`, and `circuit exec`, and only through SSH. `circuit apply` is not available for it.
:::

## The parts of an adapter

An adapter is one call of `adapter()`, in a file such as `adapters/frr/index.ts`. This one is for a route server with FRRouting, from the project [A route server](/guide/examples#a-route-server):

<<< @/../examples/route-server/adapters/frr/index.ts

Put it in `circuit.ts`:

<<< @/../examples/route-server/circuit.ts

A device then uses the name of the adapter in `platform`. The editor completes the models, the ports, and the new keys:

<<< @/../examples/route-server/sites/ix-1/rs-01.ts

| Field     | Function                                                                                                                                                      |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`    | The value of `platform`, and the name of the new keys.                                                                                                        |
| `os`      | The OS and its version. The messages and NetBox show it.                                                                                                      |
| `models`  | The ports of each model, and their names on the device. [A new model](/guide/project#a-new-model) shows the fields.                                           |
| `keys`    | The keys that the adapter adds to the language. This field is optional.                                                                                       |
| `cli`     | The prompt, the commands after each login, the command that shows the version, the text of a rejected command, and the commands that `circuit exec` can send. |
| `read`    | The command that shows the full config.                                                                                                                       |
| `secrets` | The lines with a secret. Each pattern agrees with the text before the secret. Circuit shows `<redacted>` in the position of the secret.                       |
| `plan`    | The comparison of the two configs. Refer to [The plan](#the-plan).                                                                                            |
| `render`  | The function that makes the full config of a device.                                                                                                          |

::: warning
Find all lines of your device that can have a password, a key, or an SNMP community. If `secrets` has no pattern for a line, Circuit shows its secret in the output.
:::

## New keys

First look for the function in [all fields](/reference/fields/device). Add a key only if the language does not have the function. The keys are always below the name of the platform, such as `frr: { log: { level: "informational" } }`.

Write the type of each key. The editor and `circuit validate` use the same types.

| Type                                      | Value in a device                                                  |
| ----------------------------------------- | ------------------------------------------------------------------ |
| `"string"`, `"number"`, `"boolean"`       | One value.                                                         |
| `"active\|passive"`                       | `"active"` or `"passive"`.                                         |
| `"secret"`                                | `secret("NAME")` or `secretFile("path")`.                          |
| `["string"]`                              | A list, such as `["cloudflare", "google"]`.                        |
| `{ domain: "number", "role?": "string" }` | A map with these keys. A key with `?` at its end is optional.      |
| `{ "*": "number" }`                       | A map with names that you select, such as `{ blue: 10, red: 20 }`. |

## The function render

`render` gets the device, and gives its full config as text. It also gets two functions:

- `portName("10g-1")` gives the name of the port on the device.
- `secretText(password)` gives the text for a secret. Circuit does not give the value of a secret to an adapter.

Circuit sends the new blocks in the sequence of `render`. Thus write a route policy before the BGP session that uses it.

Read only the fields that you write in the config. If a device has a field that `render` does not read, `circuit validate` shows an error:

```
rs-01: frr cannot use interfaces.ethernet.10g-1.mtu
```

Thus a setting cannot be in the file and not on the device. If you read a field, but the OS cannot use its value, throw an error that tells the user how to correct it.

## The plan

Circuit compares the lines of each block. The spaces at the start of a line show its block, as in the config of most CLIs. Circuit does not compare the sequence of the lines.

| Field      | Function                                                                                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ignore`   | The lines that are not config, such as the header. This field is optional.                                                                                                     |
| `known`    | The lines that Circuit can remove from the device.                                                                                                                             |
| `replaces` | The start of each setting with only one value. A new line replaces the old line, and Circuit does not remove the old line first. This field is optional.                       |
| `undo`     | The function that gives the command to remove a line. Without this function, Circuit writes `no` before the line. The command cannot contain a secret. This field is optional. |

If the device has a line that is not in `known`, `circuit diff` shows a problem:

```
The adapter frr does not know these lines of the device:
    router bgp 64500 > timers bgp 3 9
```

With `--experimental`, Circuit continues and keeps these lines on the device.

## Test the adapter

1. Run `circuit validate`.
2. Run `circuit diff` on a lab device. Compare each command with the documentation of the OS.
3. Send the commands manually to the lab device. Then run `circuit diff` again. The plan must be empty.

If other networks can use your adapter, [open an issue](https://github.com/takodotid/circuit/issues) with its files.
