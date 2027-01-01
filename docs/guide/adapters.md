---
description: Write an adapter in your project, for an operating system that Circuit does not have.
---

# Your own adapter

Circuit has an adapter for each OS in the table of [platforms](/reference/platforms). If your device has a different OS, you can write an adapter in your project. You do not wait for a release of Circuit.

If Circuit has the OS, but not the model, you do not need an adapter. Refer to [A new model](/guide/project#a-new-model).

To start an adapter, run [`circuit learn`](/reference/cli#learn). It makes the first files from the output of your device. An [AI agent](/guide/agents) can then complete them.

## The parts of an adapter

An adapter is one call of `adapter()`, in a file such as `adapters/frr/index.ts`. This one is for a route server with FRRouting, from the project [A route server](/guide/examples#a-route-server):

<<< @/../examples/route-server/adapters/frr/index.ts

Put it in `circuit.ts`:

<<< @/../examples/route-server/circuit.ts

A device then uses the name of the adapter in `platform`. The editor completes the models, the ports, and the new keys:

<<< @/../examples/route-server/sites/ix-1/rs-01.ts

| Field     | Function                                                                                                                                                                                             |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`    | The value of `platform`, and the name of the new keys.                                                                                                                                               |
| `os`      | The OS and its version. The messages and NetBox show it.                                                                                                                                             |
| `models`  | The ports of each model, and their names on the device. [A new model](/guide/project#a-new-model) shows the fields.                                                                                  |
| `keys`    | The keys that the adapter adds to the language. This field is optional.                                                                                                                              |
| `cli`     | The prompt, the commands after each login, the command that shows the version, the text of a rejected command, and the commands that `circuit exec` can send. Refer also to [The login](#the-login). |
| `read`    | The command that shows the full config.                                                                                                                                                              |
| `secrets` | The lines with a secret. Each pattern agrees with the text before the secret. Circuit shows `<redacted>` in the position of the secret.                                                              |
| `plan`    | The comparison of the two configs. Refer to [The plan](#the-plan).                                                                                                                                   |
| `apply`   | The commands of `circuit apply` before and after the changes. Refer to [Apply and its rollback](#apply-and-its-rollback). This field is optional.                                                    |
| `render`  | The function that makes the full config of a device.                                                                                                                                                 |

::: warning
Find all lines of your device that can have a password, a key, or an SNMP community. If `secrets` has no pattern for a line, Circuit shows its secret in the output.
:::

## The login

Circuit connects to the device through SSH. Two optional fields of `cli` are for other types of login:

- **`console`** is the serial console. It has the patterns for the two questions of the login, and the command that closes the session. You can then use [`--console`](/reference/cli#diff) and `connection.console` with the device. In `login`, the pattern must not agree with text such as `Last login: `.
- **`enable`** is the command that gives all permissions after the login. If the device asks for a password, Circuit replies with `management.privilege_password` of the device. `prompt` must agree with the prompt before this command and after it.

```ts
// adapters/nxos/cli.ts
export const cli = {
    prompt: /^[\w.-]+(\([\w-]+\))?[>#] ?$/m,
    console: { login: /(?<!Last) login: $/, password: /Password: $/, logout: "exit" },
    enable: { command: "enable", password: /Password: $/ },
    start: ["terminal length 0"],
    identify: { command: "show version", answer: /^ +NXOS: version 9\.3/m },
    refused: /^% /m,
    read_only: /^show [\w ./:-]+$/,
};
```

When Circuit closes a session on the serial console, it sends the command `logout` again until the device shows its login.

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

A [part](/guide/parts) can also have the new keys. Use the function `part` of your network, because only the network knows its adapters. For example, each member of the route server adds its session to the list:

<<< @/../examples/route-server/members/google.ts

All keys are optional in a part. If a key is mandatory, write it in the file of the device.

## The function render

`render` gets the device, and gives its full config as text. It also gets two functions:

- `portName("10g-1")` gives the name of the port on the device.
- `secretText(password)` gives the text for a secret. Circuit does not give the value of a secret to an adapter.

Circuit sends the new blocks in the sequence of `render`. Thus write a route policy before the BGP session that uses it. If a block must lose some lines too, Circuit changes the block first, and then removes the blocks that are not in the file.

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

## Apply and its rollback

`apply` has the commands around the changes:

| Field      | Function                                                                                  |
| ---------- | ----------------------------------------------------------------------------------------- |
| `enter`    | The commands that open the configuration mode.                                            |
| `leave`    | The commands that close the configuration mode.                                           |
| `save`     | The commands that save the config. After a restart, the device then has the same config.  |
| `rollback` | `arm` starts a timer on the device, and `disarm` stops the timer. This field is optional. |

`circuit apply` does these steps:

1. It sends the commands of `arm`. They get the number of minutes from `--rollback`.
2. It sends `enter`, the changes, and `leave`. If the device rejects a command, Circuit stops.
3. It closes the session and logs in again.
4. If the login is successful, it sends `disarm` and `save`.

If Circuit stops before step 4, the timer continues. When the time ends, the device loads the previous config itself. Thus a change that stops your connection does not stay on the device.

In the example, `arm` starts a timer of systemd on the server and saves the config that operates at that time. When the time ends, the timer restarts FRRouting, which then loads the saved config. Other systems have a command for this function, such as a scheduled restart. Read the documentation of your OS.

Obey these rules for the commands:

- Start the timer first, and then save the config. The timer must not start if a timer from a previous `apply` is active. If not, `arm` saves the changes of an `apply` that was not successful.
- Use only commands that do not ask a question. Circuit does not answer the questions of a device.
- Write the error text of each command in `cli.refused`. Circuit finds a rejected command only with this pattern.
- Give the login of Circuit the permission for these commands. In the example, the login must be able to run `vtysh`, `systemd-run`, and `systemctl` with `sudo`, without a password. With `systemd-run`, a user can start each program as `root`. Thus protect this login as you protect the login of `root`.

If the adapter has no `rollback`, `circuit apply` stops before it connects. With `--experimental`, Circuit applies the changes without a rollback:

```
The adapter frr has no rollback. If a change stops the connection, the device keeps the change.
```

## Test the adapter

1. Run `circuit validate`.
2. Save the full config of the device in a file, and run `circuit diff <device> --file <path>`. Circuit compares the file of the device with the saved config, and does not connect to the device.
3. Run `circuit diff` on a lab device. Compare each command with the documentation of the OS.
4. Run `circuit apply` on the lab device. Then run `circuit diff` again. The plan must be empty.
5. Test the rollback. Run `circuit apply` with `--rollback 1`, and disconnect the lab device from your network before Circuit logs in again. After the time ends, the device must have its previous config.

If other networks can use your adapter, run [`circuit share-adapter`](/reference/cli#share-adapter). It writes the text of an issue with the files of the adapter.
