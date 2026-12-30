---
description: The meaning of the words that Circuit uses, such as project, part, and plan.
---

# Glossary

## Circuit

| Word             | Meaning                                                                                                                                                                                              |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Project          | The folder with the config of your network: `circuit.ts`, and one file for each device in `sites/`. Refer to [Your first project](/guide/project).                                                   |
| Network          | The network that `circuit()` in `circuit.ts` defines. A project can have more than one network.                                                                                                      |
| Site             | A location with devices, such as an office or a colocation rack.                                                                                                                                     |
| Device           | A router, a switch, or a firewall. Each device has a file in the project.                                                                                                                            |
| Platform         | The operating system of a device, such as `routeros` for MikroTik. Refer to [Platforms](/reference/platforms).                                                                                       |
| Model            | The hardware of a device, such as `CCR2216-1G-12XS-2XQ`. The model sets the port names. In the code of Circuit, [the model](/reference/model) is the data that Circuit has after it reads a project. |
| Adapter          | The code in Circuit that reads, plans, and writes the config of one platform.                                                                                                                        |
| Plan             | The commands that make a device match its file. `circuit diff` shows the plan, and `circuit apply` sends the plan.                                                                                   |
| Apply            | To send the plan to a device. Refer to [Make a change](/guide/apply).                                                                                                                                |
| Rule             | One `{ if, then }` step, such as in a firewall chain or a route policy. Refer to [Rules](/guide/rules).                                                                                              |
| Part             | The config that one file adds to a device in a different file, such as the VLAN of a tenant. Refer to [Parts and merge](/guide/parts).                                                               |
| Check            | A test of the full network. `circuit validate` runs each check. Refer to [Checks and errors](/guide/checks).                                                                                         |
| Experimental, 🧪 | A feature that follows the documentation of the vendor, but that is not tested on a real device. To use the feature, add `--experimental`. Refer to [Platforms](/reference/platforms).               |
| Secret           | An encrypted value, such as a password: `secret("NAME")`. Refer to [Secrets](/guide/secrets).                                                                                                        |
| Community scheme | The BGP communities of your network. You write them one time, in `circuit.ts`. Refer to [BGP communities](/guide/communities).                                                                       |
| Studio           | Your project in the browser. `circuit studio` opens it. Refer to [Studio](/studio/).                                                                                                                 |

For `merge`, `literal`, `presets`, and the other globals, refer to [Globals](/guide/project#globals).

## Networking

For the meaning of networking words, refer to the [Academy glossary](/academy/glossary).
