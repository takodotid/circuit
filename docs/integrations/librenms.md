---
description: Keep every device monitored in LibreNMS, with its name, SNMP settings, location, and a device group for each site.
---

# LibreNMS

`circuit sync librenms` keeps your devices monitored in [LibreNMS](https://www.librenms.org). [How sync works](/integrations/) explains the plan, CI, and several networks.

## What it syncs

| In LibreNMS      | From your project                                                 |
| ---------------- | ----------------------------------------------------------------- |
| Address          | `connection.host`. Circuit finds the device in LibreNMS by it     |
| Name             | `name`                                                            |
| SNMP credentials | The first SNMP version 3 user, or else the version 2c community   |
| Location         | `monitoring.snmp.location`, if it has one                         |
| Device group     | The device's `site`. The group is static, and has the site's name |

## What it changes and deletes

- **Adds** each device LibreNMS doesn't monitor yet, and each missing group.
- **Changes** a device whose name, SNMP credentials, or location differ.
- **Moves** a device to its site's group, and out of any other site's group.
- **Deletes no device and no group.** The plan lists a device that is not in your project under **Left alone**, and it stays in its group.

A group with the site's name that is dynamic, with rules instead of a list of devices, is left alone too.

If a device moves to a new address, the plan adds it as a new device and lists the old address under Left alone. Remove the old one by hand.

## Before you start

1. **Use LibreNMS 26.5 or later.** Older versions can't change a device's name through the API.
2. **Turn SNMP on** in each device's file, with `monitoring.snmp`. Circuit doesn't add a device without it, and the plan says so.
3. **Let LibreNMS reach SNMP.** Put its address in `management.allow`, or in `monitoring.snmp.allow` for SNMP only.
4. **Make an API token** in LibreNMS, under your user's settings, API Settings. The user needs the right to add and change devices and device groups.

## Set it up

```ts
// circuit.ts
integrations: {
    librenms: { url: "https://librenms.example.com", api_token: secret("LIBRENMS_API_TOKEN") },
},
```

Then set the token:

```sh
circuit secrets set LIBRENMS_API_TOKEN
```

## Sync LibreNMS

`circuit sync librenms` shows a plan such as this one, then asks:

```
LibreNMS: 3 change(s)
  ~ tor-01
      display_template: "192.0.2.12" to "tor-01"
      location: null to "Rack 1"
  + edge-02, 192.0.2.2, SNMP v3 user monitor
  ~ group dc-1
      add edge-02

Left alone:
  LibreNMS monitors 192.0.2.9, which no device in the project has. Remove it there by hand if it is gone.
  sw-03 has no monitoring.snmp, so LibreNMS can't poll it.
  console-01 has no connection.host, so LibreNMS has nothing to poll.
```

LibreNMS checks that it can reach a device over SNMP before it adds it. If it can't, it refuses, and Circuit shows LibreNMS's reason.

If you change an SNMP password, apply it to the device first. Then run `circuit sync librenms`, so LibreNMS polls with the new one.
