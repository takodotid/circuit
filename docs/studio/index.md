---
description: Your project in the browser. A graph shows the network, and tables show the data. You do not need TypeScript.
---

# Circuit Studio

Studio shows your network in the browser. You do not need to know TypeScript to use it.

| To find                                                                        | Open                                |
| ------------------------------------------------------------------------------ | ----------------------------------- |
| The connections between the devices                                            | [Graph](#the-graph)                 |
| The device that has a name, an address, or a different value                   | [**Search**](#look-things-up)       |
| The devices that have a VLAN, or an address that is available                  | [VLANs, Addresses](#look-things-up) |
| The problems that you must fix                                                 | [Problems](#look-things-up)         |
| The path of an address or a VLAN, and the rule that accepts or rejects traffic | [Tools](/studio/tools)              |
| The effect of a change before you apply it                                     | [Compare](#review-a-change)         |

Studio does not change a device, and it does not change a file that you wrote. It logs in to a device only when you press [**Read the device**](#a-device-s-page). It then only reads the device.

<img class="screenshot light" src="/screenshots/studio-light.png" alt="The graph in Studio shows six devices. Three cables connect edge-01 to tor-01, tor-02, and tor-03. The layer tabs are at the top, and the legend is on the right side.">
<img class="screenshot dark" src="/screenshots/studio-dark.png" alt="The graph in Studio shows six devices. Three cables connect edge-01 to tor-01, tor-02, and tor-03. The layer tabs are at the top, and the legend is on the right side.">

## Start it

1. Run `circuit studio`, or select **Studio** in the menu. Your browser opens `http://127.0.0.1:4600`.
2. Change a file and save it. Studio shows the change automatically.

If a saved file has an error, Studio shows the error. The page keeps the last version that had no error.

With the default options, only your computer can open Studio. To stop Studio, press Ctrl+C.

| Option                 | Function                                                                                                                                     |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `--port <number>`      | The port. The default is `4600`.                                                                                                             |
| `--host <address>`     | The address on which Studio listens. `0.0.0.0` is all addresses. The default is only this computer. Refer to [Host Studio](/studio/hosting). |
| `--allow-host <names>` | The names with which users open Studio through a proxy. Put a space between the names. Studio rejects all other names.                       |
| `--no-open`            | Studio does not open the browser.                                                                                                            |

Each page has an address, such as `/devices/edge-01`. You can bookmark the address or send it to a teammate.

## The graph

The graph shows one layer of your network at a time. To select a layer, use the tabs at the top of the graph, or press 1 to 6.

| Layer     | Contents                                                                                                                        |
| --------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Cables    | One line for each cable, from the `link` of each port. The cables of one LAG are one line. A port without a `link` has no line. |
| VLANs     | The VLANs on each cable. To highlight the cables of a VLAN, select the VLAN in the side panel.                                  |
| Addresses | The prefixes that two or more devices use together.                                                                             |
| BGP       | The sessions between your devices, which Studio matches by address, and the sessions to each external AS.                       |
| OSPF      | The interfaces with the same area and the same prefix, if the two sides are not passive.                                        |
| Tunnels   | The GRE, VXLAN, and IPsec tunnels, which Studio matches by their endpoints, and the WireGuard peers.                            |

- To see the details of a device or a line, click it. To clear the selection, press Esc.
- To open the page of a device, double-click the device.
- To move a device, drag it. Studio keeps the new position on each layer.
- To get the initial positions on this layer again, press **Reset the layout**.
- To move the full graph, drag an empty area. To zoom, scroll. To see the full layer, press **Fit**.
- To go to the list of devices with the keyboard, press Tab.
- To save an image of the layer, press **Save PNG** or **Save SVG**.

The legend in the side panel tells you about each type of line, such as a line that only one end declares. If there are more than 3 lines between two devices, Studio shows one line, such as "4 cables". To see the list of the lines, click that line.

The Cables layer and the VLANs layer also show the external equipment, such as a carrier or a server, if a port has `link: { outside: "Example ISP" }`. To hide this equipment, press **External equipment**.

On the Cables layer, the devices without a cable are in the group **No cable in the config**. You cannot move these devices. The side panel shows the number of ports in the config that have no `link`.

The graph shows the data in your files, not the real cables. To check the cables, run `circuit diff` on the device. It compares the LLDP data with each `link`.

### Show the network on a large screen

**Presentation**, or the key P, shows the network on a screen for a full room, such as in a network operations center (NOC). The view changes each 6 seconds:

1. The full layer
2. The four devices with the largest number of lines, one at a time
3. The next layer that has lines.

The view waits while you point to a device or drag a device. To stop, press **Stop the presentation** or Esc. If the browser loads the page again, Studio continues to show the views.

## Tables {#look-things-up}

The tabs at the top contain tables with all the data in your files.

| Tab       | Contents                                                                                                                                                                         |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Devices   | All devices, with their site, platform, model, address, number of ports in the file, problems, and file. The name is a link to the page of the device.                           |
| VLANs     | All VLANs, with their devices, their gateways, and the number of access ports and trunk ports on each device.                                                                    |
| Addresses | Each address space with its segments, the available space, and the next available address. **All addresses** shows a mark on an address that occurs two times.                   |
| BGP       | All sessions, the values that each session gets from its group, and the device at the other end.                                                                                 |
| Cables    | All cables, with their VLANs.                                                                                                                                                    |
| Secrets   | All secrets, and the storage method of each secret. Refer to [Secrets in Studio](/guide/secrets#in-studio).                                                                      |
| Problems  | The problems that `circuit validate` finds, and each line that only one end declares. The number in the top bar is the number of these problems. A feature with 🧪 is a warning. |

**Save as CSV** at the top of a table saves the table for a spreadsheet.

**Search** finds a name, an address, or a different value in all devices. It also finds lines in the config of each device. It shows a maximum of 200 matches.

To see the description of a field, point to a field name with a dotted underline, such as `remote_as`.

Studio shows only the name of a secret, such as `secret("EDGE_01_PASSWORD")`. Only the **Secrets** tab can show the values, and only after you enter the password.

### A device's page

Most of the tabs on this page have the names of the groups in the file of the device, such as **Switching** and **Routing**. These tabs are different.

| Tab           | Contents                                                                                                                                        |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Overview      | The problems that `circuit validate` finds on the device, its role, and the connection that Circuit uses.                                       |
| Ports         | The front of the device, with each socket in its correct position for the model. To go to the row of a port in the table below, click the port. |
| Config        | The config that Circuit writes, in the commands of the vendor.                                                                                  |
| On the device | The config of the device, and the commands that `circuit apply` will send.                                                                      |
| History       | The last 50 commits that changed the file of the device. The newest commit is first.                                                            |

The drawing on the **Ports** tab has the color and the logo of the real device. A QFX5100 also has a rear view. Below each group of ports are their names in Circuit and all speeds that the ports can have, such as `1G / 10G / 25G`.

The color of a port shows its use, such as access, trunk, or shut down. A port that is not in your files is shut down.

**Read the device** logs in to the device and reads it, the same as `circuit diff`. It does not change the device, and Studio does not save a copy. It is available only when Studio runs [on your computer or behind a proxy there](/studio/hosting#the-command).

Studio cannot show a prompt for the password of your secrets. Thus, it must get the password from one of these sources:

- 1Password
- `CIRCUIT_SECRETS_PASSWORD`
- [The memory of Circuit](/guide/secrets#remembering-for-a-while).

If the password is not in one of these sources, run `circuit diff`, which shows a prompt for the password.

## Review a change

Studio compares your files with a branch, a tag, or a commit. Your project must be in git. `circuit new` puts a new project in git.

1. Open **Compare** in the top bar.
2. Select a branch, a tag, or a commit from the list. As an alternative, type its name, such as `main` or `HEAD~3`.
3. Press **Compare**.

Studio then shows:

- The added devices and the removed devices
- The config of each changed device, line by line
- The added lines and the removed lines of the graph
- The new problems and the corrected problems from `circuit validate`.

To see the changed lines in the graph, press **Show in the graph**. To go back to the graph of your files, press **Stop the comparison**.

Before you merge a pull request, check out its branch and compare it with `main`. Studio reads the two versions with the same version of Circuit. Thus, it does not show the effect of a different Circuit version.

To compare your files with a commit in the **History** tab of a device, press **compare with the files**.
