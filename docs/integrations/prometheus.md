---
description: Write a targets file for Prometheus and a credentials file for the SNMP exporter, from the devices in your project.
---

# Prometheus

`circuit sync prometheus` writes two files in your project, and you deploy them to the monitoring host. [How sync works](/integrations/) explains the plan, CI, and several networks.

## What it syncs

| File                           | What it holds                          | Who reads it                                                     |
| ------------------------------ | -------------------------------------- | ---------------------------------------------------------------- |
| [`targets`](#the-targets-file) | The devices to monitor                 | [Prometheus](https://prometheus.io)                              |
| [`auths`](#the-auths-file)     | How to log in to each device over SNMP | The [SNMP exporter](https://github.com/prometheus/snmp_exporter) |

Both hold each device with `monitoring.snmp` and a `connection.host`. The plan lists the others under **Left alone**. Neither file holds a secret, so commit them.

## What it changes and deletes

Circuit writes each file whole, so a line you add by hand is lost at the next sync. It touches nothing outside these two files.

## Before you start

1. **Turn SNMP on** in each device's file, with `monitoring.snmp`. Give it a version 3 user.
2. **Let the SNMP exporter reach SNMP.** Put its address in `management.allow`, or in `monitoring.snmp.allow` for SNMP only.

## Set it up

Say where the two files go, relative to the project:

```ts
// circuit.ts
integrations: {
    prometheus: { targets: "monitoring/targets.json", auths: "monitoring/snmp-auths.yml" },
},
```

You can leave out `auths` if you write the SNMP exporter's credentials yourself.

## Write the files

`circuit sync prometheus` shows the lines that would change, then asks. A new file shows every line with `+`. Run it again after you add or change a device.

## The targets file

It has one entry for each device, in the format Prometheus reads with `file_sd_configs`:

```json
[
    {
        "targets": ["192.0.2.1"],
        "labels": {
            "device": "edge-01",
            "platform": "routeros",
            "model": "CCR2216-1G-12XS-2XQ",
            "__param_auth": "edge-01"
        }
    }
]
```

- `device` is the name from your project, so a graph says `edge-01`, not an address.
- `__param_auth` tells the SNMP exporter to use the device's own auth, from the `auths` file.

Point Prometheus at the file. It notices when the file changes, without a restart.

```yaml
# prometheus.yml
scrape_configs:
    - job_name: network
      metrics_path: /snmp
      params:
          module: [if_mib] # what to read: the traffic and status of every port
      file_sd_configs:
          - files: [/etc/prometheus/targets.json]
      relabel_configs:
          # Ask the SNMP exporter, at 127.0.0.1:9116, about each device in the list.
          - source_labels: [__address__]
            target_label: __param_target
          - source_labels: [__param_target]
            target_label: instance
          - target_label: __address__
            replacement: 127.0.0.1:9116
```

## The `auths` file

It has one auth for each device, named after it, with the device's first SNMP version 3 user:

```yaml
# Written by `circuit sync prometheus`. Load it beside snmp.yml, with --config.expand-environment-variables.
auths:
    edge-01:
        version: 3
        username: monitor
        security_level: authPriv
        password: ${EDGE_01_SNMP_AUTH}
        auth_protocol: SHA
        priv_protocol: AES
        priv_password: ${EDGE_01_SNMP_PRIVACY}
```

`${EDGE_01_SNMP_AUTH}` is the name of the secret, from `secret("EDGE_01_SNMP_AUTH")`. If the SNMP exporter starts with `--config.expand-environment-variables`, it fills in the value from its environment:

```sh
snmp_exporter \
    --config.file=/etc/snmp_exporter/snmp.yml \
    --config.file=/etc/snmp_exporter/snmp-auths.yml \
    --config.expand-environment-variables
```

### Give the exporter the passwords

The monitoring host needs the values in its environment. Put them there in one of two ways:

- **From your secrets, when you deploy.** `circuit secrets get EDGE_01_SNMP_AUTH` prints one value. Your deploy step writes each value into an environment file, such as systemd's `EnvironmentFile=`. Let only the exporter's user read it.
- **From [1Password](/integrations/1password), if the values are there.** Write an environment file of references, such as `EDGE_01_SNMP_AUTH=op://Network/edge-01/snmp-auth`. Then start the exporter with `op run --env-file=<that file> -- snmp_exporter ...`.

### Replace `FILL_IN`

The SNMP exporter can't read two kinds of secret from its environment. Circuit writes `FILL_IN` for them, and the plan says so:

- The community of a device with only SNMP version 2c. Better, give the device a version 3 user.
- A password kept in a file with `secretFile()`.

Write the value in place of `FILL_IN` where you deploy the file, not in the project.
