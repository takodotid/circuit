---
description: The data that Circuit has in memory after it reads a project, and that the platforms read. This page is for contributors to Circuit.
---

# The model

This page is for persons who change the code of Circuit. To write a project, start with [Your first project](/guide/project).

The model is the data that Circuit has after it reads a project. It contains each network and its devices, with the config that the devices will run. The platforms read only the model. The types of the model are in `src/model.ts`. They are the types of `src/config/`, but each name is a string.

## The network

```
name           the name in circuit.ts, such as as64500
asn            the AS of the network
prefixes       the prefixes of the network, in groups with names, for devices, checks, and integrations
communities    the catalog: each community of the scheme and its meaning. nnn is a number.
sites          by name: a description, and a number for communities
devices        by hostname: one device each (refer to the next section)
checks         the checks of Circuit that the project enables, with their settings, and the checks of the project
integrations   peeringdb, librenms, netbox, prometheus
secrets        the secrets file of the network, if it is not .circuit/secrets
```

## A device

Each group has one purpose. When you add a feature, put it in the group with that purpose.

| Group                  | Purpose                                                      | Contents                                                                                                                                                                                                                          |
| ---------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`, `site`, `role` | The identity of the device                                   | The hostname, the location, and the role in NetBox                                                                                                                                                                                |
| `platform`, `model`    | The OS and the hardware                                      | The model sets the port names.                                                                                                                                                                                                    |
| `connection`           | The login that Circuit uses                                  | `host`, `port`, `user`, `console`                                                                                                                                                                                                 |
| `system`               | The settings of the full device                              | Banner, time, the DNS that the device uses, users, logins through servers, certificates, logs on the device, release channel, alarms, IP stack, CPU protection, hardware offload, the license for unsupported transceivers, VDOMs |
| `management`           | The logins of persons and tools                              | `ssh`, `telnet`, `http`, `https`, `api`, `api_tls`, `ftp`, `native_protocol`, `console`, `privilege_password`, and the permitted sources: `allow`, `interfaces`                                                                   |
| `monitoring`           | The data that the device sends to collectors                 | `snmp`, `syslog`, `flow_export`, `transceivers`, and the `probes` that the device runs                                                                                                                                            |
| `interfaces`           | All ports and interfaces, by type                            | `ethernet`, `lag`, `vlan_interface`, `bridge`, `loopback`, `gre`, `vxlan`, `ipsec`, `wireguard`, `eoip`, `pseudowire`, `pppoe_client`                                                                                             |
| `switching`            | The layer 2 settings for more than one port                  | `vlans`, `reserved_vlans`, `stp`, `dhcp_snooping`, `arp_inspection`, `ra_guard`, `lldp`, `acls`                                                                                                                                   |
| `services`             | The services that the device gives to hosts                  | `dhcp_server`, `dhcpv6_server`, `dhcp_relay`, `pppoe_server`, `ipsec_remote_access`, `dns_server`, `dns64`, `ntp_server`, `upnp`                                                                                                  |
| `routing`              | The path of the packets                                      | `router_id`, `tables`, `vrfs`, `vrf_imports`, `policy_routing`, `static_routes`, `bgp`, `ospf`, `isis`, `mpls`, `bfd`, `rpki`, `policies`, `prefix_sets`                                                                          |
| `firewall`             | The packets that the device accepts, and how it changes them | `address_sets`, `interface_sets`, `filter`, `nat`, `flood_limits`, `tcp_mss`, `conntrack_helpers`, `untracked`, `malformed`, policy-based `ipsec`                                                                                 |
| `qos`                  | The classes of traffic, and how the device sends each class  | `marking`, `classes`, `default_class`, `schedulers`                                                                                                                                                                               |

The doc comment of each field in `src/config/` gives the meaning of the field.

## The values that Circuit replaces

The model keeps the structure of each rule. Each [rule list](/guide/rules#rule-order) is an array. Before a platform reads a device, Circuit replaces the shortcuts of the config with full values:

- **Parts.** Circuit merges the parts from `include` into the device.
- **Rules.** The [shortcuts in rules](/guide/rules#shortcuts) become rules and addresses. The next list gives the sequence.
- **Interface sets.** An interface set becomes its interfaces. If PPPoE sessions join a set, the set does not change.
- **Communities.** A `{ communities }` rule becomes route rules, which Circuit divides by [neighbor AS](/guide/communities#one-policy-many-neighbors). Circuit then removes the `communities` of each neighbor.
- **Host addresses.** Some fields accept one host, such as `next_hop` or `local_address`. In these fields, Circuit removes the prefix length from an address. Thus, a site can write each address one time.
- **Prefix sets.** A prefix set that is a map becomes a list.
- **BGP.** If BGP does not have an `asn`, it gets the `asn` of the network.

Circuit expands the shortcuts of a rule in this sequence:

1. The interface or the VLAN, with `in` before `out`
2. `src`
3. `dst`
4. The `dscp` of a marking rule.

If a `src` and a `dst` are of different address families, Circuit removes that combination.

Circuit does not add other values, such as a default, the main routing table, or a description. If the model does not have a value, the platform removes the value from the device or resets it.

On Raisecom ROS, FortiOS, and EOS, a VLAN has no description. Thus, Circuit removes the description of a VLAN from the model on these platforms. If a platform cannot use a field, Circuit shows an error before it sends commands. `untrusted: true` on a VLAN is only for its check. Thus, no platform writes it.

## Checks

The built-in checks read the model. The checks of a project read each device in the structure of the config. Refer to [Your own checks](/guide/checks#your-own-checks).

## Changes from Circuit 0.x

[`circuit migrate`](/reference/cli#the-circuit-program) moves each field of a 0.x project into the groups of v1, and renames some fields. These are the renames that most projects need:

| Circuit 0.x                                                    | v1                                                                                      |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `ports`                                                        | `interfaces.ethernet`                                                                   |
| `match`, `action` of a rule                                    | `if`, `then`                                                                            |
| `offload`, `src_set`, `dst_set`, `state` of a filter rule      | `fast_path`, `src_address_set`, `dst_address_set`, `connection_state`                   |
| `to` of a NAT rule                                             | `to_address`                                                                            |
| `routing.static`, with `via` and `table`                       | `routing.static_routes`, with `next_hop` and `routing_table`                            |
| `routing.rules`                                                | `routing.policy_routing`                                                                |
| `import`, `export`, `families`, `table`, `group` of a neighbor | `import_policy`, `export_policy`, `address_families`, `routing_table`, `neighbor_group` |
| `lag`, `acl` of a port                                         | `in_lag`, `ingress_acl`                                                                 |
