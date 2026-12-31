---
description: The behavior and the limits of Circuit on MikroTik RouterOS 7, for each feature.
---

# RouterOS

Circuit configures MikroTik RouterOS 7. Write `platform: "routeros"`. We tested Circuit on a CCR2216-1G-12XS-2XQ with 7.23, an RB5009UG+S+ with 7.24, and CHR with 7.24. The [feature matrix](/reference/platforms#feature-matrix) lists the features that work.

These are the panels of the two hardware models:

<DevicePanel platform="routeros" model="CCR2216-1G-12XS-2XQ" />

<DevicePanel platform="routeros" model="RB5009UG+S+" />

## Before the first apply

- **PPPoE subscribers.** Before the first apply, move each subscriber from `/ppp secret` to RADIUS. The plan removes each local secret, PPP profile, and PPPoE server that `services.pppoe_server` does not write. Refer to [PPPoE server](#pppoe-server).
- **CHR.** Circuit disables each network adapter that is not in the config.
- **Version.** `diff` and `apply` stop if the router runs a different major version. RouterOS 6 uses different commands, thus Circuit does not configure it.
- **Certificates.** Apply a certificate through SSH. RouterOS installs a certificate from a file, thus `apply --console` fails for a certificate.

### Model limits

`circuit validate` checks the limits of the CCR2216 and the RB5009.

| Model   | Limit                                                                                                          |
| ------- | -------------------------------------------------------------------------------------------------------------- |
| CCR2216 | A LAG holds a maximum of 8 ports. If a LAG has more ports, Circuit shows an error.                             |
| CCR2216 | The hardware ACLs hold approximately 5 different port ranges. If the config has more, Circuit shows a warning. |
| RB5009  | The router has no serial console, thus Circuit rejects `connection.console`.                                   |
| CHR     | The ports are the network adapters of the virtual machine: `virtual-1` is `ether1`.                            |

If the switch chip cannot hold a hardware ACL rule, that rule and all rules after it are invalid.

### Switch chips

The switch chip of a model sets which functions its hardware has. The data comes from the MikroTik manual: [L3 hardware offloading](https://manual.mikrotik.com/docs/bridging-and-switching/l3-hardware-offloading/), [Prestera chips](https://manual.mikrotik.com/docs/bridging-and-switching/marvell-prestera-switch-chip-features/), and [other chips](https://manual.mikrotik.com/docs/bridging-and-switching/switch-chip-features/).

| Switch chip                                                                                           | `system.hardware_offload` | `ingress_acl` and `ethertypes` | `storm_control` |
| ----------------------------------------------------------------------------------------------------- | ------------------------- | ------------------------------ | --------------- |
| Marvell Prestera (98DX and 98CX), such as the CCR2116, the CCR2216, and the CRS3xx                    | ✅                        | ✅                             | ✅              |
| 88E6393X, such as the RB5009                                                                          | ❌                        | ✅                             | ❌              |
| QCA8337, QCA8386, Atheros8316, and Atheros8327                                                        | ❌                        | 🧪                             | ❌              |
| 88E6190, 88E6191X, MT7531, MT7621, RTL8367, EN7523, IPQ-PPE, Atheros7240, Atheros8227, and ICPlus175D | ❌                        | ❌                             | ❌              |
| No switch chip                                                                                        | ❌                        | ❌                             | ❌              |
| A chip that is not in this table                                                                      | 🧪                        | 🧪                             | 🧪              |

We tested Circuit on a CCR2216 (98DX8525) and an RB5009 (88E6393X). The other data comes only from the manual. To add a model with its chip, refer to [A new model](/guide/project#a-new-model). The command `/interface ethernet switch print` shows the chip as `type`, after the name of its vendor.

### Names

RouterOS reserves some names. `circuit validate` rejects these names:

- An interface with the name `lo`, which is the internal loopback of the router.
- A VRF with the name of an interface. RouterOS creates an interface for each VRF.

## Switching

### 802.1ad service tags

- Write `tpid: "0x88a8"` on all switched ports and LAGs, or on none. All these ports are on one bridge, and the bridge has one TPID, the EtherType of the VLAN tag.
- If a bridge uses `0x88a8`, a frame with an 802.1Q tag is untagged on each port. An access port puts the frame in its VLAN and keeps the tag in the frame, as a QinQ port does.

Circuit rejects these features on such a bridge, because we did not test them there:

- DHCP snooping, RA guard, and `stp: false`
- `ethertypes`, `bound_to`, `vlan_translation`, and hardware ACLs
- Pseudowires, VPLS, and EVPN segments

## Interfaces

### VLAN interface on an inner VLAN

A VLAN interface with `inner_vlan_id` is on top of the VLAN interface of the outer VLAN. If the config has no such interface, Circuit adds one with the name of the VLAN.

### Forward error correction

- Without `fec`, a CCR2216 uses no error correction. If the other end uses error correction, the link stays down.
- An Arista DCS-7060CX automatically uses RS-FEC on a 100G DAC. That link needed `speed: "100g"` and `fec: "rs"` together.
- `rs` works at 25G, 50G, and 100G. `base_r` works at 25G, 40G, and 50G. `circuit validate` rejects all other pairs.

### Rate limits

- Write `rate_limit` on a VLAN interface or a routed port. Circuit rejects `rate_limit` on a switched port or LAG, because the queue there gets no routed traffic.
- Circuit rejects `rate_limit` together with a `fast_path` rule, because the flows of that rule skip the queue.
- If you use `system.hardware_offload`, write a rate limit only on a VLAN interface with `hardware_offload: false`.
- A burst is a multiple of one thousandth of the rate. The maximum burst is 10 times the rate.

## Routing

### OSPF traffic engineering

Circuit does not disable traffic engineering. The plan stops and shows the cause: the routing process of RouterOS crashed in each test of this change.

### BGP

- A session with a `routing_table` announces only the prefixes for which this table has a route. `circuit validate` shows a warning for each missing prefix. If the session announces no prefix, `circuit validate` shows an error.
- If a neighbor is `passive` and `multihop`, write its `local_address`. Without this address, RouterOS listens on only one address, which RouterOS selects.
- The maximum of `prepend` is 15.

### VRFs

- Give each VRF a minimum of one interface. RouterOS rejects a VRF without an interface.
- `vrf_imports` needs `routing.bgp`, because RouterOS moves routes between tables through BGP. If the network needs no BGP session, write `bgp: {}`.
- Circuit rejects `vrf_imports` with `main`, and together with an L3VPN.

### IS-IS on the two levels

- Circuit rejects `level2_to_level1`. A router on the two levels sends all level 2 routes into level 1, and its filter chain stopped none of these routes.
- `circuit validate` shows a warning about `level_capability: "level-1-2"`.
- The level 1 routers behind such a router got no default route from it.

### RSVP-TE tunnels

- **Traffic of a tunnel.** A tunnel transmits only the pseudowires that have its `destination` as their far provider edge router (PE). These include the pseudowires that BGP creates for a VPLS. Routes and the traffic of an L3VPN use LDP and the IGP. A route cannot point into a tunnel.
- **Tunnels with IS-IS.** If the IGP is IS-IS, write `explicit_path`, and no `admin_groups`. CSPF, the path calculation, reads the traffic engineering data of OSPF. IS-IS has no such data.
- **Standby.** Write `standby` only on the first secondary path. RouterOS prepares only one secondary path before a failure: the first path that starts.
- **Return to the primary path.** A tunnel on a secondary path tries its primary path again at intervals of approximately 30 seconds.
- **Failure of a tunnel.** If a tunnel goes down, it keeps its pseudowires. RouterOS discards their frames until the tunnel is up again.
- **No protection.** RouterOS has no fast reroute, no link protection, and no node protection.

::: details How Circuit writes it

RouterOS keeps the priorities and the record route setting of a tunnel only on its paths. Thus Circuit writes these settings on each path of the tunnel.

:::

### Pseudowires and VPLS

If a router has a pseudowire or a VPLS, write `mtu: 1496` or less on each of its VLAN interfaces. When the pseudowire runs, RouterOS lowers the MTU to 1496 and rejects a higher value.

### LDP

- In an LDP policy, a `prefix` must be a host route, /32 or /128. For other prefixes, write a prefix set.
- With LDP for IPv6, `targets` and pseudowires need `prefer_ipv4_transport: true`. Also write this setting on each router that has an LDP session with this router.

### EVPN

- RouterOS 7.24 runs EVPN only on VXLAN. RouterOS has no EVPN on MPLS, no EVPN-VPWS, and no EVPN multihoming.
- Give each segment different route targets. The EVPN routes of RouterOS have VNI 0. Thus the VXLAN endpoints (VTEPs) identify the segment of a route only by its route targets.
- If a neighbor has `l2vpn-evpn`, give the neighbor no other address family.
- RouterOS announces no IP address with a MAC address, and no IP prefix (type 5 routes).
- RouterOS announces no route for its VLAN interfaces. The far VTEPs flood the frames to these interfaces.

## Firewall and NAT

### External address sets

An address set with the value `"external"` is a RouterOS address list. Circuit does not change the entries of this list.

### NAT64 and DNS64

Circuit rejects NAT64 and DNS64. MikroTik's NAT page shows that RouterOS has no NAT64, and the DNS server of RouterOS has no DNS64. A CHR with 7.24.6 has no setting for these features.

## IPsec

### Route-based tunnels

Circuit rejects route-based tunnels. Write a policy-based tunnel in `firewall.ipsec`.

::: details The cause

- RouterOS 7.24 has no XFRM interface, which a route-based tunnel needs.
- RouterOS 7.25.2 has XFRM interfaces. This version was the newest stable release at the time of the test. After an export of `/ip ipsec`, a policy on an XFRM interface applied to all packets, and also to the management traffic of the router. Circuit exports the config of the router before each plan.
- The policy of a second XFRM interface did the same without an export.

:::

### Policy-based tunnels

- A policy-based tunnel cannot run together with a `fast_path` rule. The flows of that rule skip the policies of IPsec.
- The `local_address` of the tunnel must not be in a VRF, because RouterOS runs IKE only in the main routing table.
- `ca_certificate` must be the only certificate on the router without a private key. RouterOS accepts the certificate of a peer if one of the certificates on the router signed it.

A policy-based tunnel does not accept these settings at this time:

| Rejected                                            | Cause                                                                                   |
| --------------------------------------------------- | --------------------------------------------------------------------------------------- |
| AES-GCM in IKE                                      | The IKE daemon does not have it.                                                        |
| `nat_traversal: "always"`, ESP in UDP without a NAT | RouterOS has no setting for it.                                                         |
| `nat_keepalive`                                     | RouterOS has no setting for it.                                                         |
| A `liveness_check` with an interval                 | If a peer does not reply, RouterOS tries again each 5 seconds. No setting changes this. |
| `remote_identity`                                   | RouterOS does not always check the identity. The next paragraph gives the details.      |

RouterOS identifies a peer by the ID that the peer sends, not by the subject of the certificate. RouterOS checks this ID only when the peer starts IKE. When RouterOS starts IKE, RouterOS accepts each identity of the peer.

### Remote access

- Write one remote access on a router, with one traffic selector. If a client requests a tunnel for all its traffic, RouterOS gives the client only the first selector.
- Remote access cannot run together with a `fast_path` rule. The flows of that rule skip the policies of IPsec.
- IKE has no AES-GCM and runs only in the main routing table, the same as for a policy-based tunnel.
- `ca_certificate` must be the only certificate on the router without a private key.
- The RADIUS servers for EAP can be in a VRF.
- RouterOS also gives a client the selectors as the subnets of its configuration payload.

::: info Approximately 1 login in 256 fails

On RouterOS 7.24.6, IKE on UDP 4500 fails for a client if the first byte of the client's IKE SPI is zero. The router then sends no reply. Each login uses a new SPI, thus a new try has the same probability of failure.

:::

## Quality of service

### Traffic that skips QoS

Traffic skips the marking and the queues if it is on the fast path, or if the switch chip routes it.

| With                      | Marking                                                                                                                | Scheduler                                               |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| A `fast_path` rule        | Rejected                                                                                                               | Rejected                                                |
| `system.hardware_offload` | Only for a rule with an `in_interface` or `out_interface` that matches a VLAN interface with `hardware_offload: false` | Only on a VLAN interface with `hardware_offload: false` |

### Trust

- Circuit rejects `qos_trust` on a switched port. A routed packet comes in through a VLAN interface, not through the bridge port.
- The router uses the DSCP and the PCP to put each packet of its own traffic into a queue.
- From 7.15, some CRS3xx, CRS5xx, CCR2116, and CCR2216 models have trust settings in their switch chip. Circuit does not use these settings, because a CHR has no switch chip for a test.

::: details How Circuit writes it

- The forward chain of the mangle table gives each routed packet a packet mark before the marking rules.
- The mark shows the trust setting of the interface where the packet came in: `qos-trust-dscp`, `qos-trust-pcp`, or `qos-trust-dscp-pcp`.
- A packet from a different interface gets `qos-trust-none`. The class of a marking rule replaces the mark.
- The postrouting chain of each scheduler sends `qos-trust-none` to the queue of the default class. The chain uses the DSCP or the PCP only if the mark lets it.

:::

### Schedulers

- Write the `rate` of the scheduler, and the `max` of each strict queue.
- Circuit rejects a scheduler on a switched port, because routed packets go out through the VLAN interface.
- A strict queue keeps its `max` and goes first. A weighted queue keeps its share of the bandwidth that the strict queues do not keep.
- The bandwidth that a weighted queue does not use goes to the other weighted queues in equal parts, not by share.
- An interface without `scheduler` has one queue: the first packet in is the first packet out.

::: details How Circuit writes it

- RouterOS uses Hierarchical Token Bucket (HTB) for its queues. HTB first gives each queue the rate that the queue keeps. HTB then gives the remaining bandwidth by priority.
- Circuit gives the weighted queues no different priorities. With different priorities, one queue gets all the remaining bandwidth.
- Circuit does not limit a weighted queue to its share. With such a limit, the link stays idle when the other queues are empty.
- The `class` of a marking rule is a packet mark with the name of the class. Each scheduler puts the packet in its queue by this mark before the scheduler checks the DSCP.
- The `pcp` of a class is the ingress priority of RouterOS. This is the PCP of the VLAN tag that a packet came with. The scheduler checks the PCP after the DSCP.

:::

### Queue depth and RED

- Random Early Detection (RED) of RouterOS counts bytes, thus Circuit counts a packet as 1500 bytes. A queue of full-size packets holds `depth_packets`. A queue of smaller packets holds more packets.
- Circuit rounds the thresholds of RED down to full packets. RouterOS rejects two thresholds with the same number.
- RouterOS has no setting for how frequently RED discards packets between its thresholds.

::: details How Circuit writes it

A queue with `depth_packets` gets a separate queue type: a FIFO of that number of packets, or RED.

:::

### Policing with two rates

RouterOS has no policer with two rates (RFC 2698). The `limit-at` and `max-limit` of a queue shape with HTB, which holds the traffic above these rates. The `limit` matcher of the firewall polices one rate.

## Services

### PPPoE server

- Keep the subscribers in RADIUS, not in `/ppp secret`.
- The plan sets the profiles `default` and `default-encryption` back to the defaults of RouterOS.
- A prefix that RADIUS sends (`Delegated-IPv6-Prefix`) needs no setting. The session delegates this prefix, with or without `prefix_delegation`.

### DHCP servers with RADIUS

Configure the RADIUS server to accept a client only by its MAC address. RouterOS sends an empty password, and this `User-Name`:

| Server | `User-Name`                                                                  | Example             |
| ------ | ---------------------------------------------------------------------------- | ------------------- |
| DHCP   | The MAC address of the client, in uppercase                                  | `52:54:00:00:0B:02` |
| DHCPv6 | The MAC address in the DUID, the DHCP identifier of the client, in uppercase | `52:54:00:00:0B:01` |

- All the DHCP and DHCPv6 servers with `radius` use the same list of RADIUS servers and the same `acct_interim_interval`.
- If the accept of the RADIUS server has a `Session-Timeout`, the lease has that length.
- A DHCPv6 server with `radius` requests only delegated prefixes from RADIUS, and gives no address. Thus Circuit rejects `radius` together with `pool` there.
- A prefix in the accept (`Delegated-IPv6-Prefix`) replaces a prefix from `prefix_delegation`.
- If RADIUS sends a change of authorization or a disconnect for a lease, RouterOS replies with a NAK.

### Option 82

Tests on RouterOS showed that Option 82 (RFC 3046) works on a DHCP relay.

- RADIUS can accept a home by its line. If a relay added Option 82 to a request, RADIUS gets the circuit ID and the remote ID of that request.
- The IDs come as the `Agent-Circuit-Id` and the `Agent-Remote-Id` of RFC 4679.
- A RouterOS relay with `relay_agent_information` puts the 6 bytes of the MAC address of its interface in the circuit ID. FreeRADIUS prints this ID as `0x525400000a03`.
- The remote ID contains the MAC address of the client.

## Users and management

### Roles

Circuit creates a RouterOS group for each role. We tested the two groups on a CHR.

| Group               | Permissions                                                             |
| ------------------- | ----------------------------------------------------------------------- |
| `circuit-read-only` | Log in, read the config, and use tools such as ping and traceroute      |
| `circuit-operator`  | The same permissions, and also change the config and restart the router |

The two groups cannot manage users, see secrets, or capture packets. For `apply`, use an `admin` user. RouterOS rejects the backup before a change if a user has one of the other two roles.

### Revoked certificates

- If one CA has a `crl_url`, write one on each CA of the device. RouterOS checks certificates against the lists for the full router.
- If a certificate points to the list of its CA, and the router does not have that list, RouterOS rejects the certificate.
- RouterOS has no OCSP (RFC 6960).

## Monitoring

### Syslog over TLS

Circuit does not have this feature. RouterOS 7.24 sends syslog through TLS and checks the CA of the collector. However, RouterOS does not send the length that RFC 5425 puts before each message, and sends no line feed after the message. Thus a collector cannot find the end of a message.
