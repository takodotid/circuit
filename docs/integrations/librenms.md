---
description: Monitor each device in LibreNMS, with its name, SNMP settings, location, and a device group for each site.
---

# LibreNMS

`circuit sync librenms` updates your devices in [LibreNMS](https://www.librenms.org), which monitors them. For the plan, for CI, and for projects with more than one network, refer to [How sync works](/integrations/).

## Data

| In LibreNMS      | From your project                                                                     |
| ---------------- | ------------------------------------------------------------------------------------- |
| Address          | `connection.host`. Circuit uses this address to find the device in LibreNMS.          |
| Name             | `name`                                                                                |
| SNMP credentials | The first SNMP version 3 user. If there is no such user, the community of version 2c. |
| Location         | `monitoring.snmp.location`, if the device has one                                     |
| Device group     | The `site` of the device. The group is static, and has the name of the site.          |

## Changes and deletions

- **New devices and groups.** Circuit adds each device that LibreNMS does not monitor, and each missing group.
- **Changed devices.** Circuit changes a device if its name, SNMP credentials, or location are different.
- **Groups.** Circuit moves a device to the group of its site, and removes it from the groups of other sites.
- **No deletions.** Circuit does not delete a device or a group. If a device is not in your project, the plan shows it below "Circuit does not change these items". The device stays in its group.

A dynamic group has rules, not a list of devices. If a group with the name of the site is dynamic, Circuit does not change the group.

If a device gets a new address, the plan adds it as a new device, and shows the previous address below "Circuit does not change these items". Remove the previous device manually.

## Before you start

1. **Version.** Use LibreNMS 26.5 or a newer version. Previous versions cannot change the name of a device through the API.
2. **SNMP.** Enable SNMP in the file of each device, with `monitoring.snmp`. Circuit does not add a device without SNMP, and the plan shows that device.
3. **Access.** Put the address of LibreNMS in `management.allow`. As an alternative, put it in `monitoring.snmp.allow`, for access to SNMP only.
4. **API token.** Make an API token in LibreNMS, in **API Settings** of your user. The user must have permission to add and change devices and device groups.

## Configuration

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

`circuit sync librenms` shows a plan such as this one, and then a prompt:

```
LibreNMS: 3 change(s)
  ~ tor-01
      display_template: "192.0.2.12" to "tor-01"
      location: null to "Rack 1"
  + edge-02, 192.0.2.2, SNMP v3 user monitor
  ~ group dc-1
      add edge-02

Circuit does not change these items:
  sw-03: LibreNMS cannot poll this device, because it has no `monitoring.snmp`.
  LibreNMS monitors 192.0.2.9, but no device in the project has this address. If the device is removed, delete it in LibreNMS manually.
  console-01: LibreNMS cannot poll this device, because it has no `connection.host`.
```

Before LibreNMS adds a device, it checks that it can connect to the device through SNMP. If the connection fails, LibreNMS rejects the device, and Circuit shows the cause that LibreNMS gives.

If you change an SNMP password, apply the change to the device first. Then run `circuit sync librenms`. LibreNMS then uses the new password.
