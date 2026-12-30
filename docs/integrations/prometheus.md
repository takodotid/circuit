---
description: Write a targets file for Prometheus and a credentials file for the SNMP exporter, from the devices in your project.
---

# Prometheus

`circuit sync prometheus` writes two files in your project. You deploy the files to the monitoring host. For the plan, for CI, and for projects with more than one network, refer to [How sync works](/integrations/).

## Data

| File                           | Contents                            | Read by                                                          |
| ------------------------------ | ----------------------------------- | ---------------------------------------------------------------- |
| [`targets`](#the-targets-file) | The devices to monitor              | [Prometheus](https://prometheus.io)                              |
| [`auths`](#the-auths-file)     | The SNMP credentials of each device | The [SNMP exporter](https://github.com/prometheus/snmp_exporter) |

The two files contain each device that has `monitoring.snmp` and `connection.host`. The plan shows the other devices below "Circuit does not change these items". The files do not contain secrets. Thus, you can commit them.

## Changes and deletions

Circuit writes the full file each time. If you add a line manually, the next sync removes the line. Circuit does not change other files.

## Before you start

1. **SNMP.** Enable SNMP in the file of each device, with `monitoring.snmp`. Add a version 3 user.
2. **Access.** Put the address of the SNMP exporter in `management.allow`. As an alternative, put it in `monitoring.snmp.allow`, for access to SNMP only.

## Configuration

Write the paths of the two files, relative to the project:

```ts
// circuit.ts
integrations: {
    prometheus: { targets: "monitoring/targets.json", auths: "monitoring/snmp-auths.yml" },
},
```

If you write the credentials of the SNMP exporter manually, do not include `auths`.

## Write the files

`circuit sync prometheus` shows the lines that will change, and then a prompt. For a new file, it shows all lines with `+`. After you add or change a device, run the command again.

## The targets file

The file has one entry for each device. Prometheus reads this format with `file_sd_configs`:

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

- `device` is the name from your project. Thus, a graph shows `edge-01`, not an address.
- `__param_auth` tells the SNMP exporter which entry of the `auths` file to use.

Give Prometheus the path of the file. When the file changes, Prometheus reads it again without a restart. In this example, the SNMP exporter listens on `127.0.0.1:9116`, and the module `if_mib` reads the traffic and the status of all ports.

```yaml
# prometheus.yml
scrape_configs:
    - job_name: network
      metrics_path: /snmp
      params:
          module: [if_mib]
      file_sd_configs:
          - files: [/etc/prometheus/targets.json]
      relabel_configs:
          - source_labels: [__address__]
            target_label: __param_target
          - source_labels: [__param_target]
            target_label: instance
          - target_label: __address__
            replacement: 127.0.0.1:9116
```

## The `auths` file

The file has one entry for each device, with the name of the device. The entry uses the first SNMP version 3 user of the device:

```yaml
# `circuit sync prometheus` writes this file. Load it together with snmp.yml, and set --config.expand-environment-variables.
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

`${EDGE_01_SNMP_AUTH}` is the name of the secret, from `secret("EDGE_01_SNMP_AUTH")`. If you start the SNMP exporter with `--config.expand-environment-variables`, it gets the value from its environment:

```sh
snmp_exporter \
    --config.file=/etc/snmp_exporter/snmp.yml \
    --config.file=/etc/snmp_exporter/snmp-auths.yml \
    --config.expand-environment-variables
```

### Give the passwords to the exporter

The SNMP exporter needs the values in its environment. Use one of these two methods:

- **From your secrets, when you deploy.** `circuit secrets get EDGE_01_SNMP_AUTH` prints one value. In your deploy step, write each value into an environment file, such as `EnvironmentFile=` of systemd. Give read access to that file only to the user of the exporter.
- **From [1Password](/integrations/1password), if the values are there.** Write an environment file with references, such as `EDGE_01_SNMP_AUTH=op://Network/edge-01/snmp-auth`. Then start the exporter with `op run --env-file=<that file> -- snmp_exporter ...`.

### Replace `FILL_IN`

The SNMP exporter cannot read two types of secrets from its environment. Circuit writes `FILL_IN` for these secrets, and the plan shows them:

- The community of a device that has only SNMP version 2c. If possible, use a version 3 user on that device.
- A password in a file, with `secretFile()`.

Replace `FILL_IN` with the value in the location where you deploy the file, not in the project.
