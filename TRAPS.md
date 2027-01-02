# Traps

This file records unusual behavior of the systems around Circuit. The `TRAPS.md` of each platform is for the behavior of its devices. If an entry gives no source, it comes from an old code comment, and there is no recorded test.

## Transport

- After a session ends, the console relay can keep the serial port busy for some seconds. Thus Circuit tries a busy port again.
- A console can print its login prompt two times. If Circuit sends the name between the two prompts, the name is lost. Thus Circuit waits until the console is silent.
- Some consoles print the command prompt two times after a login.
- Some devices lock an account after a small number of rejected logins. Thus Circuit does not try a rejected login again.
- Before the first try, `ssh2` gives `null` for the two arguments of `authHandler`.
- `ssh2` removes the zero bytes at the start of an Ed25519 key that it makes (`mscdex/ssh2#1390`). This error occurs for approximately 1 key pair in 256, and only a test makes keys with `ssh2`.
- An SSH channel of `ssh2` closes only after something reads its output. If nothing reads the output of the console relay, Circuit does not know that the relay stopped.
- Each request to an SSH agent has a separate connection. Thus Circuit can close a request that gets no reply.

## Integrations

- NetBox 4.5 and later have version 2 tokens, which start with `nbt_`. Their header is `Authorization: Bearer`. The header of the other tokens is `Authorization: Token`.
- The `next` link in a list of NetBox is an absolute URL. If NetBox is behind a proxy, the link can contain a different host. Thus Circuit uses only the path of the link.
- NetBox does not accept a virtual interface as a member of a LAG.
- The integration uses API v0 of LibreNMS 26.10. The field `display_template` is available from LibreNMS 26.5.
- If a list is empty, LibreNMS replies with the status 404.
- PeeringDB does not accept a `netixlan` record without an address. A read does not need an API key.
- With `--config.expand-environment-variables`, `snmp_exporter` reads a password from its environment. It cannot read an SNMP v2c community from there.
- YAML 1.1 does not read `yes`, `no`, `on`, `off`, and `null` as text. Thus Circuit puts these words in quotation marks.
- Without a login, the API of GitHub accepts 60 requests in an hour. Thus Circuit keeps the security advisories for 2 minutes.

## Secrets

- The cost of scrypt (N = 2^17, r = 8, p = 1) is the minimum in the OWASP Password Storage Cheat Sheet. It uses 128 MiB, and the default `maxmem` of Node is 32 MiB. Thus `SecretsFile.SCRYPT.maxmem` is 256 MiB.

## Windows

- While a program runs, Windows does not let a different program delete or replace its file, but it permits a new name for the file. Thus `install.ps1` and an update give the old file a new name, and Circuit deletes that file at a later start.
- `cmd` does not read a path with the usual escape characters for quotation marks.
- A program that `cmd` starts, such as `ping`, opens a console window.
- Windows PowerShell 5.1 does not always use TLS 1.2, and GitHub needs it. Thus `install.ps1` adds TLS 1.2.
- A PowerShell pipe changes the ends of the lines. Thus `install.ps1` gives `SHA256SUMS` to `ssh-keygen` as a file.

## Bun, Git, and terminals

- Bun gives a new process the environment from the start of Bun, unless the code sets `env`.
- The `console` of Bun does not use `process.stdout.write`. Thus a filter must change the two.
- Git does not copy `core.hooksPath` into a clone.
- In a linked worktree, Git sets `GIT_DIR` for a hook, but it does not set `GIT_WORK_TREE`. Then Git reads each folder as the top of the repository.
- If a person commits the hook on Windows, a clone on Linux or macOS has the file without its execute permission.
- A terminal sends a carriage return for the Enter key.
- The terminal of VS Code does not send Ctrl+Q to the program.
- If a Stop hook of Claude Code stops with exit code 2, the agent gets its error text and continues.

## Workflows

- `.github/workflows/devices.yml` starts three CHR routers in QEMU. Their links are:
    - `ether2` of the first CHR to `ether2` of the second CHR
    - `ether3` of the first CHR to `ether2` of the third CHR
    - `ether3` of the second CHR to `ether3` of the third CHR.
- Each link is a TCP socket between two QEMU processes, and the end that listens must start first. Thus the sequence is the first, the second, and then the third CHR.
- QEMU gives the same MAC addresses to the adapters of each virtual machine. Thus the workflow gives a MAC address to each end of a link. RouterOS puts the MAC address of `ether1` in its DHCPv6 DUID, thus the second and third CHR also have one there.
- The first CHR has a fourth adapter, which the edge router example does not name. Thus Circuit disables it. This adapter is a tap in a network namespace of the runner, and it is the laptop in the test of remote access.
- The user network of QEMU gives each `ether1` its management address with DHCP. The workflow replaces the DHCP client with that address. The connection can close before the reply comes. Thus the workflow reads the address again after the change.
- The user `admin` of a new CHR has no password.
- FreeRADIUS stops its search at the PPP entry of the `users` file. Thus the subscribers of the tests are at the start of that file.
- The AppArmor profiles of Ubuntu let `charon` and `swanctl` read only the `strongswan` folders in `/etc`. The test keeps its files in a different folder. Thus the workflow removes the profiles.
- On macOS, `script` loses the input that comes before the question. Thus `installers.yml` sends each answer some seconds after its question.
- The versions `OLDER` and `NEWER` in `installers.yml` are stable releases, because a maintainer can delete a release candidate.
- Circuit 1.0.0-rc.1 installs an update before it prints its version, and it prints more lines. Thus the installers read only the line with the version.
- The link check does not include circuit.tako.id, because a new page is on that website only after a release. It does not include npm and Cisco, because they reject automatic clients.
- GitHub lets only the tags `v*` run in the environment `release`.
- `zizmor` tells you to write a path in this repository as `$/`, but `actionlint` 1.7.12 rejects that form (`rhysd/actionlint#711`). Thus `.github/zizmor.yml` does not apply the rule `self-repository` to `release.yml`.

## Examples

- Before RFC 2865, some RADIUS servers used ports different from 1812 and 1813. The routers `edge-01` of `colocation` and `bng-01` of `edge-router` write those older ports.

## Panels of the models

The field `sources` in `src/platforms/<os>/panels.ts` has the URLs. This list tells which source gave which data.

Each color is the median of the metal in a photo. The measured area does not include reflections or shadows. The logos and their sources are in `src/platforms/logos.ts`.

- **DCS-7060CX-32S:** The management port has a symbol, not a number. Thus its label in the drawing is `MGMT`. The Arista data sheet gives the height, 4.4 cm. The positions, the port numbers, and the width without the rack ears come from the photos in the NetBox device type library. The color and the position of the logo come from the same photo.
- **FG-3700D:** The Fortinet supplement gives the positions and the port numbers. The size comes from a copy of the Fortinet data sheet on `cdn.blueally.com`. The colors and the position of the logo come from the photo on the first page of the supplement. The form of the green area comes from the drawing in the NetBox device type library. The drawing does not show the white pattern behind the sockets on the right.
- **QFX5100-48S-6Q:** The Juniper hardware guide gives the size, the port numbers, and the management panel. The SFP+ ports are 0 to 47, and the QSFP+ ports are 48 to 53. On that panel, C0 is `em0` (RJ45) and C1 is `em1` (SFP). The positions, the colors, and the logo at the rear come from the photos in the NetBox device type library. The front has no logo. The guide tells that the fan modules are blue or gold, because the color shows the direction of the air. Thus the drawing gives them no color.
- **RAX721-C-6C48:** The size and the positions come from a copy of the Raisecom data sheet on `tiacom.ua`. Its picture is too small to show the port numbers. The port numbers and the speed of each group come from two photos that the owner gave on 2 January 2027. The even ports are at the top. The 10G ports are 1 to 24, and the 25G ports are 25 to 48. The commands of the device give the numbers 1 to 24 to the 25G ports. Thus the drawing puts `twenty-fivegige 1/2/1` at socket 25. This sequence was not tested on a device. The color and the position of the logo come from the picture in the data sheet.
- **CCR2216-1G-12XS-2XQ:** The MikroTik dimension drawing gives the size. The positions come from the front photo on the product page. The arrows on that photo put port 1 at the bottom and port 2 at the top. The color and the position of the logo come from the front photo in the NetBox device type library. The device has the MikroTik logo from before 2022, not the logo of today.
- **RB5009UG+S+:** The front view in the MikroTik dimension drawing gives the size and the positions. The port numbers and the color come from the photos on the product page. The device shows `SFP+`, `2.5G`, and then 2 to 8. The logo is on the top, thus the front view does not show it.
- **CE6855-48S6Q-HI:** The positions come from the photo in a copy of the Huawei CloudEngine 6850 data sheet on `people.ucsc.edu`. The port numbers come from the drawing of the CE6857 in that data sheet, which has the same front. The console and the management port are at the rear. The photos of the reseller `hi-network.com` give the colors of the front and the lid, and the logo.

The speeds of the ports in `models.ts` are the speeds of the full port. They do not include the speeds of a port that is divided into more than one port. They come from these sources:

- **CCR2216-1G-12XS-2XQ:** The MikroTik manual gives 1G, 2.5G, 10G, and 25G for the SFP28 ports, and 40G, 50G, and 100G for the QSFP28 ports. The product page gives 10/100/1000 for the management port. Some of these speeds need `speed`, because the port does not find them automatically.
- **RB5009UG+S+:** The MikroTik page about the compatibility of interfaces gives 1G, 2.5G, and 10G for the SFP+ port. The product page gives 10/100/1000 for seven ports, and 2.5G for one port. No source that we found shows if the 2.5G port also has 10M and 100M. Thus the model has only 1G and 2.5G for that port.
- **CE6855-48S6Q-HI:** The CloudEngine 6850 data sheet lists GE and 10GE transceivers for this series of switches. No source that we found gives the speeds of this one model.
- **RAX721-C-6C48:** The product page of `primatel.co.id` gives 1G, 10G, and 25G for 24 ports, 1G and 10G for 24 ports, and 40G and 100G for 6 ports. The photo of the owner shows 1/20/25G for the 25G ports, and not 10G.
- **QFX5100-48S-6Q:** The Juniper hardware guide gives 100M, 1G, and 10G for the SFP+ ports, 40G for the QSFP+ ports, and 10/100/1000 for the management ports.
- **FG-3700D:** The data sheet gives 1G and 10G for 20 ports, and only 10G for 8 ports with a very low latency. The Fortinet page about the fast path shows that these are the ports 25 to 32. The supplement shows a light for 10M, 100M, and 1G at the management ports. The checks accept 1G on all these ports, because no test on a device showed that the ports 25 to 32 reject it.
- **DCS-7060CX-32S:** The Arista data sheet gives 40G and 100G for a full QSFP100 port. The EOS manual gives 100M, 1G, and 10G for the SFP+ ports. The checks accept only 1G and 10G there, and the model has the same speeds. The switch shows `10/100/1000` for the management port.
