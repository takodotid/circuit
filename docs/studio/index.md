---
description: Your project in the browser. The network drawn, everything in tables, no TypeScript needed.
---

# Circuit Studio

Studio shows your network in the browser. You don't need to read TypeScript to use it.

| To find out                                             | Open                                |
| ------------------------------------------------------- | ----------------------------------- |
| What is connected to what                               | [Graph](#the-graph)                 |
| Which device has a name, an address, or any other value | [**Search**](#look-things-up)       |
| Which ports carry a VLAN, or which address is free      | [VLANs, Addresses](#look-things-up) |
| What needs fixing                                       | [Problems](#look-things-up)         |
| Why traffic does or doesn't get through                 | [Tools](/studio/tools)              |
| What a change does before it goes live                  | [Compare](#review-a-change)         |

Nothing you do in Studio changes a file or a device. It logs in to a device only when you press [**Read from the device now**](#a-device-s-page), and then it only reads.

<img class="screenshot light" src="/screenshots/studio-light.png" alt="Studio's graph of cables between edge-01 and tor-01, with the layer tabs at the top and the legend beside it.">
<img class="screenshot dark" src="/screenshots/studio-dark.png" alt="Studio's graph of cables between edge-01 and tor-01, with the layer tabs at the top and the legend beside it.">

## Start it

1. Run `circuit studio`, or pick **Studio** in the menu.
2. Your browser opens `http://127.0.0.1:4600`.
3. Save a file, and Studio updates by itself.

Only your machine can reach it. Ctrl+C stops it.

| Option                 | What it does                                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `--port <number>`      | The port. The default is `4600`.                                                                                    |
| `--host <address>`     | Where it listens. `0.0.0.0` is every address. The default is this machine only. See [Host Studio](/studio/hosting). |
| `--allow-host <names>` | The names people use to reach it, behind a proxy. Studio refuses any other name.                                    |
| `--no-open`            | Don't open the browser.                                                                                             |

Every page has its own address, such as `/devices/edge-01`, to bookmark or send.

## The graph

The graph draws your network one layer at a time. Pick a layer at the top of the drawing, or press 1 to 6.

| Layer     | What it draws                                                                       |
| --------- | ----------------------------------------------------------------------------------- |
| Cables    | One line per cable, from each port's `link`. The cables of one LAG are one line.    |
| VLANs     | The VLANs each cable carries. Pick a VLAN in the side panel to light its cables.    |
| Addresses | Address ranges that devices share.                                                  |
| BGP       | Sessions between your devices, matched by address, and sessions to each AS outside. |
| OSPF      | Interfaces in one area and one prefix, where neither side is passive.               |
| Tunnels   | GRE, VXLAN, and IPsec tunnels, matched by their endpoints, and WireGuard peers.     |

- Click a device or a line to see what it is. Esc clears the selection.
- Double-click a device to open its page.
- Drag a device to move it. Studio remembers the place on each layer.
- Drag the empty space to move the drawing, and scroll to zoom.
- Press Tab to reach the list of devices with the keyboard.
- Press **Save PNG** or **Save SVG** to keep a picture of the layer.

The legend in the side panel says what each line means, such as a line that only one end declares. More than 3 lines between two devices are drawn as one, such as "4 cables". Click it for the list.

The graph shows what your files say, not what is plugged in. To check the cables, run `circuit diff` on the device: it compares what LLDP sees with each `link`.

### Present on a big screen

**Present**, or the key P, shows the network on a wall screen, such as in a NOC. Every 6 seconds it moves on: first the whole layer, then its four busiest devices one by one, then the next layer that has lines.

It waits while you point at a device or drag one. **Stop presenting** or Esc stops it. A screen that reloads keeps presenting.

## Look things up

The tabs at the top list everything in your files.

| Tab       | What it lists                                                                                              |
| --------- | ---------------------------------------------------------------------------------------------------------- |
| Devices   | Every device, with its platform, model, site, ports declared, and findings. Each opens the device's page.  |
| VLANs     | Every VLAN, its gateways, and the access and trunk ports on each device.                                   |
| Addresses | Each address space with its segments, what is free and the next free address, and every address in use.    |
| BGP       | Every session, what it takes from its group, and what is at the far end.                                   |
| Cables    | Every cable, with the VLANs it carries.                                                                    |
| Problems  | What `circuit validate` finds, and every line only one end declares. The count in the top bar is the same. |

**Save as CSV** above a table saves it for a spreadsheet.

**Search** finds a name, an address, or any other value in any device, up to 200 matches.

Point at a field name with a dotted underline, such as `remote_as`, to see what it means.

A secret shows as its name, such as `secret("EDGE_01_PASSWORD")`. Only the **Secrets** tab can show values, and it asks for the password. See [Secrets in Studio](/guide/secrets#in-studio).

### A device's page

Most of its tabs follow the groups of the device's file, such as **Interfaces** and **Routing**. Three tabs are different.

| Tab               | What it shows                                              |
| ----------------- | ---------------------------------------------------------- |
| Config            | The config Circuit writes, in the vendor's own commands.   |
| On the device now | What the device runs, and what `circuit apply` would send. |
| History           | The commits that changed the device's file, newest first.  |

**Read from the device now** logs in to the device and reads it, like `circuit diff`. It changes nothing, and Studio keeps no copy.

Studio can't ask for your secrets' password. The button works when the password comes from 1Password, `CIRCUIT_SECRETS_PASSWORD`, or [Circuit's memory](/guide/secrets#remembering-for-a-while). Otherwise, run `circuit diff`, which asks for it.

## Review a change

Studio compares your files now with a branch, a tag, or a commit. Your project must be in git, which `circuit new` sets up.

1. Open **Compare** in the top bar.
2. Pick a branch, tag, or recent commit, or type one, such as `main` or `HEAD~3`.
3. Press **Compare**.

Studio then shows:

- The devices added and removed, and the config of each changed device, line by line.
- The lines of the graph added and gone. **Show in the graph** draws them, and **Stop comparing** goes back to the graph as it is.
- The findings of `circuit validate` that are new or gone.

Before you merge a pull request, check out its branch and compare with `main`. Studio reads both sides with the Circuit you run now, so changes to Circuit itself don't show.

To compare from a commit in a device's **History** tab, press **compare with now**.
