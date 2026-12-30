# VRP traps

We saw this behavior on a CE6855 with V200R005. If an item has a different source, the item gives that source. The items use these terms:

- A trial is a commit with `commit trial`. When the time of the trial ends, the switch restores the previous configuration (a rollback).
- Lines that "went into a candidate" were not committed, unless the item gives a commit.
- Port 10GE1/0/48 was not in use during the tests.
- If an item has the mark "(no proof)", the source is a code comment or a limit in the code. We did not test the fact on a device, and we have no reference for it.

A CE6855 on V200R005C00SPC800 printed each `PRINTED` text in `test/platforms/vrp*.test.ts`, after a trial. The names in the text are those of the test files.

## Sessions and the console

- CAUTION: When the first login asks you to change the password, always answer N. The answer Y replaces the password immediately, and no stored credential works after that. We did not test the answer N on a device.
- SSH negotiates an ECDSA host key, but the switch signs incorrectly with that key. Thus the handshake fails. Pin `ssh-rsa`.
- After some connections in a short time, the switch rejects new connections before authentication. It is not known how long this continues. Open one connection at a time.
- An account locks after a small number of failed logins, and the switch rejects the last ten passwords. A retry loop locks the account.
- If a script sends a `?`, the switch runs the `?` and does not show help. Do not send a `?` from a script.
- The column of the caret below a rejected line includes the prompt. To find the position of the error in the command, subtract the length of the prompt from the column.
- A console with only a password (`password_only`) shows `Please Press ENTER.` after a logout or a rejected password. For an incorrect password it shows `Error: The password is invalid.`
- We did not test `return` from a system view, or Enter after a logout, on a device.
- When the switch asks a question, it reads the next line as the answer. This occurs for each line that you send (V200R005C00SPC800):
    - After a `peer ... timer` line, the switch read the next `peer ...` line as no.
    - After `commit trial` during a trial, the switch read the next line as yes, and that answer was the confirmation of the trial.
    - The switch read `display clock` as yes, and `interface Vlanif3999` and `display configuration candidate` as no.
    - Thus Circuit answers each question.
- `quit` from the system view with lines in the candidate shows `Are you sure to commit them before exiting? [Y(yes)/N(no)/C(cancel)]`. Before you exit, send `clear configuration candidate`.
- CAUTION: Do not send `reset saved-configuration` through the network. The command erases the management address.

## Commits and the candidate

- Changes go into a candidate, and `commit` applies them. `commit` does not write to flash. Without `save`, a reboot restores the previous configuration. `save` asks a `[Y/N]` question.
- The prompt shows the commit state. `[~host]` shows no uncommitted changes, and `[*host]` shows uncommitted changes. If you are not sure, read `display configuration candidate`.
- `abort` is not a command here. `clear configuration candidate` discards the uncommitted changes.
- `commit trial <seconds>` commits the changes until the time ends, and then the switch automatically does a rollback. `abort trial` gives `Unrecognized command`. A `commit` during the trial shows `The trial configuration will be confirmed. Continue? [Y/N]` (V200R005C00SPC800).
- `display configuration candidate` shows the uncommitted lines as you sent them, not as the switch prints them. To see the printed text, commit the lines. `display configuration candidate merge` prints the running configuration together with the candidate, as the switch prints them, without a commit (V200R005C00SPC800).
- `display configuration candidate merge` prints the entries of a prefix list without the name of the list, `ip ip-prefix index 10 permit 198.51.100.0 24`. After a commit, they print with the name (V200R005C00SPC800).
- An empty block such as `bfd` enters its view. The next line goes into that view unless you first exit the view.
- If a view rejects a line, the line runs in the view above it. In the view of a port, `qos car inbound cir 200000 cbs 250000` exited that view. The system view accepted the line as a CAR (committed access rate) profile with the name `inbound` (in a candidate, not committed).

## VLANs, trunks, and LAGs

- A trunk forwards the untagged frames of its native VLAN only when the trunk also has that VLAN in its permitted list. The adapter adds it.
- By default, a trunk forwards VLAN 1. Thus Circuit sends `undo port trunk allow-pass vlan 1` first (no proof).
- `vlan batch` has all VLANs on one line. The switch rejects an undo of a list that includes a VLAN with an L3 interface. A change sends only the new VLANs, and `undo vlan batch` for the VLANs to remove.
- `undo vlan batch` also removes the settings of each VLAN. Thus a plan sends no undo for the lines in the view of the VLAN (no proof).
- Two VLANs cannot have the same name. Thus a new VLAN cannot use the current name of a different VLAN. Circuit first removes the VLANs that are not in use, and their VLAN interfaces, in the same candidate.
- A port joins an Eth-Trunk only while it has no other setting. A description is also a setting.
- The switch removes an Eth-Trunk only when no port is in it. Before that, `undo interface Eth-Trunk39` gives "The parameter of trunk command is invalid, because the trunk has member interfaces" (V200R005C00SPC800, in a candidate).
- VLAN translation is `port vlan-mapping vlan <on the cable> map-vlan <VLAN>` on a trunk or LAG. It prints after `port trunk allow-pass vlan`. The switch rejects a second mapping to the same VLAN: "The interface does not support N:1 VLAN mapping" (V200R005C00SPC800, committed with `commit trial`).
- The TPID (tag protocol identifier) of 802.1ad is `qinq protocol 88a8` on a port or an Eth-Trunk (V200R005C00SPC800, committed with `commit trial`):
    - The line prints first in its view. `0x88a8` gives `Wrong parameter`.
    - `qinq protocol 8100`, the default, does not print. `undo qinq protocol` accepts no value.
    - A QinQ port rejects the line: "The configuration failed because the type of the port is dot1q-tunnel".

## Layer 2 protection and LLDP

- `stp bpdu-protection` is only in the system view, for all edge ports at the same time. In the view of a port it gives `Unrecognized command`.
- There is no RA (router advertisement) guard. All views reject `ipv6 nd raguard`, `ipv6 raguard`, and `nd raguard`.
- There is no ND (neighbor discovery) snooping. On the S series of Huawei, the untrusted ports of ND snooping drop router advertisements. `nd snooping enable` gives `Unrecognized command` in the system view. `nd snooping trusted` and `ipv6 nd snooping trusted` give the same error in the view of a port.
- DHCP snooping is `dhcp enable` and `dhcp snooping enable`, then `dhcp snooping enable` or `dhcp snooping trusted` in the view of a port (in a candidate, not committed).
- `arp anti-attack check user-bind enable` gives `Unrecognized command` in the view of a port. The view of a VLAN accepts the line, and prints it after the name of the VLAN (committed with `commit trial`, without `dhcp snooping enable`).
- The spanning tree guards, DHCP snooping, and QinQ went into a candidate only. It is not known how the switch prints them.
- The MAC limit of a port is `mac-address limit maximum N`:
    - The switch also accepts `mac limit maximum N`. `mac-limit` and `port-security max-mac-num` are not commands here.
    - The default action, discard, and the alarm do not print.
    - When you send the line again, it changes only the options that it gives. Its undo accepts no value, `undo mac-address limit`.
    - The switch rejects `mac limit` while `port-security enable` is on.
- `display lldp neighbor` shows each port with LLDP on, and also the management port: `10GE1/0/2 has 1 neighbor(s):` or `has 0 neighbor(s)`. It does not show a port with `lldp disable`. `Port ID` comes before `System name`, and some values have spaces at the end. The short version of the command puts each neighbor on one line in fixed columns. Thus Circuit reads the full version.
- LLDP is off by default. The switch rejects an LLDP setting on a port until LLDP is on for the full switch.

### A port bound to its hosts

On V200R005C00SPC800, `commit trial` committed these lines on port 10GE1/0/48 and on a LAG of it. The next plan was empty. A change and the removal went into a candidate.

- There is no IPv6 source guard. `ipv6 source check user-bind enable` gives `Unrecognized command` in the view of a port and of a VLAN. `ip source check user-bind enable` in the view of a port checks IPv4.
- `user-bind static ip-address <first> to <last> mac-address <mac> interface <port> vlan <id>` adds one binding for each address. Each binding prints on a different line, with its MAC address in lowercase: `0200-0000-000a`. If the LAG is not on the switch, a binding to it gives `Wrong parameter`.
- The switch rejects `mac-address static <mac> <port> vlan <id>` until the port is in the VLAN: "The VLAN of the MAC address entry is not associated with the port". The line prints after the interfaces, and a binding prints after the SSH keys.
- `undo mac-address learning disable` undoes `mac-address learning disable action discard`. With `action discard`, the undo gives `Too many parameters`. A port accepted that line, `traffic-filter acl 4000 inbound`, and `traffic-filter ipv6 acl <name> inbound` together.

### MUX VLANs

A private VLAN is a MUX VLAN. On V200R005C00SPC800, `commit trial` committed one on port 10GE1/0/48 and new VLANs. The next plan was empty. A change and the removal went into a candidate.

- The view of the principal VLAN has `mux-vlan`, `subordinate separate <id>`, and `subordinate group <id>`. If you send two groups one after the other, they print as one list, `subordinate group 3985 to 3986`.
- The view of a port then has `port mux-vlan enable vlan <id>`. Without `vlan <id>` it gives `Incomplete command`.
- Before `mux-vlan` in the VLAN, `port mux-vlan enable` on a port gives "Please enable MUX-VLAN in VLAN command mode".
- A subordinate VLAN accepts no VLAN interface: "The VLAN has been configured to MUX VLAN". It accepts no static MAC address: "The configuration failed because the VLAN is MUX VLAN".
- A trunk accepted `port mux-vlan enable vlan <id>` in a candidate.
- A VLAN with ARP inspection cannot be a subordinate VLAN. `subordinate separate` for one gave "The VLAN has been configured to DAI attribute".
- `display mux-vlan` shows the principal VLAN, each subordinate VLAN as `separate` or `group`, and the ports of each.
- A second `subordinate group <list>` adds its VLANs to the list. When `undo vlan batch` removes a subordinate VLAN, it also removes the VLAN from the list. `undo subordinate group <id>` after that gives "The VLAN does not exist".
- A port can join a different VLAN of its MUX VLAN only after you remove the port from its first VLAN. Before that, `port default vlan 3985` gives "The port 10GE1/0/48 can not be added into VLAN 3985 because another one in this MUX-VLAN group has been enabled on this port".
- The switch does not remove a subordinate VLAN that has a port in it: "Please disable MUX-VLAN on the port first".
- The switch does not remove a principal VLAN with subordinates: "One or more subordinate VLAN has been configured for the VLAN. Delete the configurations of the subordinate VLAN first".
- Thus Circuit removes the ports from the MUX VLAN first, then removes the subordinate VLANs, then the other VLANs.
- In the guide of Huawei, a trunk that connects two switches with a MUX VLAN also has each secondary VLAN on it. It is not known how a trunk with only the principal VLAN transmits the MUX VLAN.
- In the guide of Huawei, a MUX VLAN does not work if a port has a MAC limit.

## Routed ports

On V200R005C00SPC800, the tests used port 10GE1/0/48 with `vlan reserved for main-interface 3950 to 3951`. `commit trial` committed routed ports in the main routing table and in a VRF. The next plan was empty, and the switch then restored the previous configuration. A change, the move from a switched port, and the removal went into a candidate.

- Until the switch has a reserved range for routed ports, a port rejects `undo portswitch`: `The configure is invalid because of insufficient reserved vlan for main-interface`. The switch gives each routed port the first free VLAN of the range. `display vlan reserved for main-interface resource` shows that VLAN.
- The range prints as sent, in its block before `vlan batch`. The switch accepts a second range that is apart from the first range, and keeps the two ranges.
- The switch rejects these ranges:
    - A range of one VLAN: `Error: The VLAN list is invalid.`
    - A range that overlaps a different range.
    - A range from VLAN 1: `Wrong parameter`.
    - A range with 4064: "VLAN 4064 has been used by reserved VLAN". The switch keeps 4064 to 4094 for its services.
    - A range with a VLAN that is on the switch: "Some of VLANs <97-99> have been used".
- `vlan batch` rejects a VLAN in a range with `Wrong parameter`.
- The switch rejects `undo vlan reserved for main-interface` while a port has a VLAN of the range: "VLAN 3950 has been used by the interface 10GE1/0/48". It rejects `portswitch` while the port has a layer 3 setting: "Please delete the existing non-default configurations on the interface first". Thus a plan first removes the settings of the port, then sends `portswitch`, then removes the range.
- The switch accepted `undo portswitch` with a description and `lldp disable` on the port.
- `undo portswitch` prints first in the view of the port. The other settings print as on a VLAN interface, in this sequence:
    1. The description, the VRF, the addresses, VRRP, OSPF, IS-IS, MPLS, router advertisements, and the DHCP relay.
    2. `lldp disable`, `dhcpv6 server`, uRPF, the rate limits, and `traffic-filter`.
- `connect-interface` of a BGP session and a static route give the name of the port, `10GE1/0/48`.
- `undo ip vpn-instance <name>` also removes the addresses of a port bound to the VRF. The switch then rejects `undo ipv6 address` on that port: "The specified IPv6 address does not exist". Thus a plan removes a VRF after the ports and interfaces release it. `undo ip binding vpn-instance` needs the name of the VRF. Without it, the undo gives `Incomplete command`.
- When you bind an interface to a VRF, the switch removes the addresses of the interface. Thus the binding comes before the addresses (no proof).
- The switch rejects `interface 10GE1/0/48.1` while the port is switched: `The port does not support sub-interface, because the port is not layer 3 mode`. On the routed port, a candidate accepted it with `dot1q termination vid <id>` and an address.

## Addresses, static routes, and tunnels

On V200R005C00SPC800, the tests used VLAN interfaces of new VLANs with no ports, and sessions that were not established. `commit trial` committed the lines, the next plan was empty, and the switch then restored the previous configuration. A change and the removal went into a candidate.

- A static route through an interface prints the interface before its next hop, `ip route-static 198.51.100.0 255.255.255.0 Vlanif3981 192.0.2.2`. An IPv6 route prints in capitals, `ipv6 route-static 2001:DB8:1:: 48 Vlanif3981 FE80::2`. If the interface is not on the switch, the switch rejects the route with `Wrong parameter`. Circuit sends such routes after the interfaces, and removes them first.
- A loopback, `interface LoopBack0`, prints `description`, `ip binding vpn-instance`, `ipv6 enable`, its addresses, then its OSPF settings, as sent. OSPF runs on it as a point-to-point link. A session from it is `peer <address> connect-interface LoopBack0 <address>`.
- A GRE tunnel, `interface Tunnel0`, accepts `tunnel-protocol gre`, `source <address>`, and `destination <address>`, and prints them after its addresses. A route through it is `ip route-static <prefix> <mask> Tunnel0`.
- `qinq termination` gives `Unrecognized command` in the view of a VLAN interface.
- A second `ipv6 address` or `vrrp vrid <n> virtual-ip` in the view of an interface is added to the first. Thus a plan removes the previous address. When you remove the last address of a VRRP group, the switch also removes the other settings of the group, such as `preempt disable`. Thus a plan sends the new address first. On V200R005C00SPC800, during a trial, a candidate accepted a change on a routed port, and the plan against the candidate was empty.
- `ip urpf enable` is the loose mode of uRPF (unicast reverse path forwarding). The CloudEngine command reference has only this mode for a VLAN interface. We did not test the line on a switch.

## BFD

- `ospf bfd enable` starts with `ospf`, the same as the `ospf 1` header, but opens no block. Only `ospf <number>` opens one.
- BFD intervals are 50 to 1000 ms, and the multiplier is 3 to 50. All other values give "Wrong parameter". `detect-multiplier 3` is the default and does not print.
- When you send `ospf bfd min-tx-interval ...` again, it changes only the options that it gives. Thus a previous `detect-multiplier 50` stays. If a change replaces an interval or removes a multiplier, Circuit first removes the timers. The undo accepts the full line.
- A static route with BFD first needs a template for its next hop, `ip route-static bfd <next hop> local-address <own address>`. Without it, the switch rejects the route with "The bfd parameter template does not exist". If you send a template again, it replaces the full previous template. The undo accepts the next hop with no other value, `undo ip route-static bfd <next hop>`.
- A static route prints `preference`, `description`, then `bfd enable`. Its undo accepts the destination and next hop with no other value. With `preference` after them, the switch rejects the undo with "Too many parameters".

## OSPF

On V200R005C00SPC800, the tests used VLAN interfaces of new VLANs with no ports. `commit trial` committed the lines, the next plan was empty, and the switch then restored the previous configuration.

- `ospf dr-priority 1`, the default, does not print. `undo ospf dr-priority` and `undo ospf network-type` accept no value. With a value, they give `Too many parameters`.
- A range prints as sent: `abr-summary <address> <mask>`, then `not-advertise` or `cost <n>`, from 0 to 16777214. The undo accepts its address and mask with no other value.
- The neighbors of an NBMA (Non-Broadcast Multiple Access) link are the `peer <address>` lines of the process. `p2mp-peer` and `ospf p2mp-peer` give `Unrecognized command` in the view of a VLAN interface.
- A virtual link is `vlink-peer <router ID>` in the view of its transit area. It prints as sent, with no timers.
- When no timer is set, `display ospf interface` shows hello 30 s and dead 120 s on an NBMA or point-to-multipoint link. On a broadcast link it shows 10 s and 40 s.
- `undo ospf 1 router-id <id>` gives `Too many parameters`. `undo ospf 1` removes the process, and asks a `[Y/N]` question.
- Each passive interface has a line, `silent-interface Vlanif<n>`, which prints after `import-route direct` or `static`. A new line does not replace the previous line. Thus each line needs an undo.
- If an NSSA (Not-So-Stubby Area) gets summaries, a border router announces a default route into it only with `nssa default-route-advertise`. This comes from the documentation of Huawei, and we did not test it on a switch.
- We did not test area types, timers, and authentication on a switch. They come from the documentation of Huawei (decision 114).

### OSPF in a VRF and on a tunnel

The test conditions are those of [static routes and tunnels](#addresses-static-routes-and-tunnels).

- OSPF in a VRF is `ospf 1 router-id <ID> vpn-instance <name>`, which prints as sent. `undo ospf 1` removes it.
- OSPF on a tunnel is point-to-point. `ospf network-type p2p` does not print there. The switch rejects `ospf network-type broadcast`: `The command is invalid, because the specified OSPF command can not be run on tunnel interfaces`. A loopback also runs OSPF as point-to-point.

## IS-IS

On V200R005C00SPC800, `commit trial` committed a process with no interface. The next plan was empty, and the switch then restored the previous configuration.

- While the route-policy is not on the switch, the switch rejects `import-route isis level-2 into level-1 filter-policy route-policy <name>`, and the same line with `ipv6`: `The specified route-policy does not exist`. Circuit writes route-policies before IS-IS.
- The process prints its IPv6 lines after its other lines, between two ` #` lines, which the plan ignores. `is-level level-1-2`, the default, does not print.
- `ipv6 enable` without a topology gives IPv6 a different topology from IPv4, with a different metric, `isis ipv6 cost`. `topology standard` shares the topology of IPv4.
- `cost-style wide` applies to the process (no proof).
- `cost-style` and `is-level` give the message `IS-IS process 1 will be reset`. `set-overload` shows `Continue? [Y/N]`, and `undo isis 1` shows a question before it deletes the process.
- A second `network-entity` adds an area address and keeps the first. Thus Circuit sends a new NET before it removes the previous NET.
- During a trial, a candidate accepted that change and the removal. The candidate also accepted a new policy of a leak, and a new topology that replaced the previous topology. We then cleared the candidate.

### IS-IS on VLAN interfaces

On V200R005C00SPC800, `commit trial` committed IS-IS on VLAN interfaces of new VLANs with no ports. The next plan was empty, and the switch then restored the previous configuration.

- Until `ipv6 enable` is on a VLAN interface, it rejects `ipv6 address` with `IPv6 has not been enabled`. It rejects `isis ipv6 enable 1` with `Please enable IPv6 on this interface first`. The interface prints its IPv6 address in capitals.
- The key of level 1 is `area-authentication-mode` in the process, and the key of level 2 is `domain-authentication-mode`. Each is `md5 cipher <key>` or `hmac-sha256 key-id <id> cipher <key>`, and the switch accepts key IDs 0 to 65535. `hmac-sha1` gives `Unrecognized command`. `md5` shows the warning `The algorithm is not safe`, and the switch accepts it.
- The key of a hello is `isis authentication-mode ...` on the interface, with `level-1` or `level-2` after it. For the two levels, write no level. On a point-to-point link, a level gives `Too many parameters`, because the link has one hello with one key.
- Each key prints as a cipher, `cipher %^%#...%^%#`, before `level-1` or `level-2`. The switch accepts a new key, which replaces the previous key.
- The undo of the key of a hello has its level, `undo isis authentication-mode level-1`, or no value after it. The undo of the key of a level is `undo area-authentication-mode` or `undo domain-authentication-mode`.
- `isis bfd enable` and `isis bfd min-tx-interval ... detect-multiplier ...` print as sent. The two lines need `bfd` in the system view. `undo bfd` shows `The BFD process will be deleted. Continue? [Y/N]`. A candidate accepted `undo bfd` before the `undo isis bfd` lines of the VLAN interface.
- `isis silent` prints with a space after it, and `isis ipv6 cost` prints before `isis cost`.

## BGP

On V200R005C00SPC800, `commit trial` committed each of these, and the next plan was empty. We then removed each.

- V200R005 does not have these:
    - Large communities: `ip large-community-filter`, `if-match large-community-filter`, and `apply large-community` give `Unrecognized command`.
    - `goto next-node` and `route-policy <name> address-family mismatch-deny`.
    - `apply ip-address next-hop blackhole` (`Wrong parameter`).
    - A length for `if-match as-path length`: `Too many parameters`.
- A peer that has an AS rejects a different AS: `peer <address> as-number <new>` gives `The peer already exists in AS <old>`. Circuit removes the peer with `undo peer`, which asks a `[Y/N]` question and removes all lines of the peer. It then writes the full peer again.
- `peer ... timer`, `peer ... enable` in the IPv6 family, `undo peer`, and `undo bgp` ask a `[Y/N]` question.
- The switch automatically enables an IPv4 peer in `ipv4-family unicast`, and prints `peer <address> enable` there. An IPv6 peer needs the line.
- IPv6 addresses print in capitals: `peer 2001:DB8::1`, `network 2001:DB8:: 32`. An IPv4 `network` prints its mask, `network 203.0.113.0 255.255.255.0`, also when you send a length.
- Without `peer ... advertise-community`, the switch sends no communities to a peer (the CloudEngine command reference). Circuit writes the line for each peer.
- Without a route-policy on a session, VRP accepts and announces all routes (no proof). Thus Circuit writes `circuit-reject-all` for a session without a policy.
- `route-limit ... idle-timeout` accepts 1 to 1200 full minutes (no proof).
- The hold time is 0, or 3 to 65535 seconds, and the keepalive is 0 to 21845 seconds. The hold time must be a minimum of three times the keepalive. One command sets the two (no proof).
- A session from an IPv6 address uses `connect-interface` with an IPv6 address. The command reference has this line, but no switch showed how the line prints.

### Route-policies and lists

The test conditions are those of [BGP](#bgp).

- A prefix list entry that you send with only `less-equal` also prints its lower bound, `203.0.113.0 24 greater-equal 24 less-equal 32`. If the length is 0, it does not: `:: 0 less-equal 128`. An entry with no range, `192.0.2.0 24`, prints as sent.
- A well-known community prints as its name: `permit 65535:65281` prints as `permit no-export`. `65535:666` prints as a number.
- `undo route-policy <name> node <number>` accepts no `permit` or `deny`. When you enter a node that is on the switch, the switch shows `Info: This sequence is being overridden.` and keeps the lines of the node.
- A node can have more than one `if-match community-filter` line, and each prints on a different line.
- A prefix list that only denies matches no route. A node examines the routes of each family only against the list of that family. Thus a route of the other family goes through a node that has only such a list (the route-policy reference of Huawei).
- If one entry of the filter contains more than one community, `apply comm-filter <name> delete` does not remove a community. Thus Circuit writes one entry for each community (the `apply comm-filter delete` reference of Huawei).
- These limits are in the code (no proof):
    - 51 characters in the name of an AS path filter or a community filter.
    - 80 characters in the description of a node.
    - 32 communities in one `apply community`.
    - The switch numbers nodes and list entries in steps of 10.

### Sessions, aggregates, and VRFs

On V200R005C00SPC800, the tests used VLAN interfaces of new VLANs with no ports, and sessions that were not established. `commit trial` committed the lines, the next plan was empty, and the switch then restored the previous configuration. A change and the removal went into a candidate.

- `peer <address> valid-ttl-hops 1` prints as sent, and its undo has no value.
- `peer <address> default-route-advertise` prints in the view of the family, with a space after it.
- `graceful-restart` is in the BGP view, for all sessions: `peer <address> graceful-restart` gives `Unrecognized command`. If BGP runs, `undo graceful-restart` shows `Changing the parameter in this command resets the peer session. Continue? [Y/N]`.
- `aggregate <address> <mask> detail-suppressed` prints first in the view of its family, with two spaces after it. An IPv6 aggregate prints in capitals with its length. If an aggregate contains a route, the routing table has a route to `NULL0` for the aggregate. Its undo accepts the address and mask with no other value.
- `confederation id <AS>` and `confederation peer-as <AS> ...` print after `router-id`. A new `peer-as` list shows the warning `This operation will reset all peers in specified confederation sub-AS`, and the switch accepts it. The aggregator of an aggregate is the AS of the confederation.
- V200R005 has no BGP roles and no RPKI: `peer <address> local-role provider`, `rpki`, and `prefix origin-validation enable` give `Unrecognized command`.
- `ipv4-family unicast` of BGP accepts `import-rib vpn-instance <name> route-policy <name>`. In the `ipv4-family` of a VPN instance, that line gives `Unrecognized command`. `redirect vpn-instance <name>` in a traffic behavior gives `Incomplete command` (in a candidate).
- The `ipv4-family vpn-instance <name>` of the BGP view contains the full sessions of a VRF: `peer <address> as-number` and all other lines of each. `peer <address> enable` gives `Unrecognized command` there, and is not necessary for a session. When you enter the view, the switch shows the warning `NO RD is configured for the specified VPN instance` and accepts the line.
- `display bgp peer` shows the IPv4 sessions of the main routing table, and `display bgp ipv6 peer` shows the IPv6 sessions. `display bgp vpnv4 vpn-instance <name> peer` shows the sessions of a VRF. Each prints below `Peer V AS MsgRcvd MsgSent OutQ Up/Down State PrefRcv`. A session that was not established shows `Idle`, `Connect`, or `Active`. Without BGP, each command prints no text.
- A BGP session cannot become established on the switch without a second device. A static route from the main routing table to the loopback of a VRF, `ip route-static <address> 255.255.255.255 vpn-instance <name> <address>`, gives "The next-hop address is invalid".

## MPLS

On V200R005C00SPC800, the tests used VLAN interfaces of new VLANs with no ports. `commit trial` committed MPLS, and the next plan was empty. A change, a new LSR ID, and the removal went into a candidate. There was no LDP neighbor, and thus no LDP session was established.

- MPLS needs no license: the license guide of Huawei for the CE6800 lists none for MPLS. The `standard` forwarding template (`display system resource`) accepts MPLS. A trial accepted MPLS with no reboot.
- A VLAN interface rejects `mpls` before `mpls` in the system view, "Please enable MPLS in global mode". It rejects `mpls ldp` before `mpls` on the interface, "Please enable MPLS on the interface". The interface prints the two lines after its OSPF lines.
- `mpls ldp` prints its IPv4 lines after ` #`, below ` ipv4-family`, also when there are none.
- `outbound peer <peer> fec ip-prefix <list>` prints with two spaces after it. Its undo is `undo outbound peer <peer> fec`. With the list, the undo gives `Too many parameters`. The switch does not accept a policy for all peers together with a policy for one peer: "This specific peer's outbound configuration will be invalid, because the global outbound is configured already". `inbound peer` gives `Unrecognized command`.
- VRP labels only host routes unless the `mpls` view has `lsp-trigger all`. With it, `display mpls lsp` showed an LSP for each route of the switch, and also for the route of the management network.
- A targeted session, `mpls ldp remote-peer <name>` with `remote-ip <address>`, accepts the address as its name. It sends hellos immediately. If no nearer device has the address, they go through the default route.
- `undo mpls ldp` shows "This operation will delete all MPLS LDP configurations ... Continue? [Y/N]". `undo mpls` shows "All the MPLS configurations will be deleted. Continue? [Y/N]".
- A new `mpls lsr-id` that replaces the previous ID shows "All MPLS services will be deleted and services related to LSR-ID will fail. Continue? [Y/N]". The other parts of MPLS stay. `undo mpls lsr-id` accepts no address.
- The switch does not remove a loopback if its address is the LSR ID. `undo interface LoopBack0` gives "Cannot delete this interface because the primary IP address of this interface is used as MPLS LSR ID". Thus a plan removes a loopback after MPLS. A candidate accepted that during a trial, and the plan against it was empty.
- There is no LDP for IPv6. `ipv6-family` gives `Unrecognized command` in `mpls ldp`, and `mpls ldp ipv6` on a VLAN interface gives `Too many parameters`. `display mpls ldp` shows `IPv6-family : Off`.
- There is no RSVP-TE:
    - In the `mpls` view, `mpls te`, `mpls rsvp-te`, and `mpls te cspf` give `Unrecognized command`.
    - `explicit-path`, `tunnel-protocol mpls te` on a tunnel, and `mpls-te enable` in an OSPF area also give this error.
    - `mpls te` on a VLAN interface gives `Too many parameters`.
- There is no pseudowire or VPLS:
    - `display mpls l2vc`, `display vsi`, and `l2 binding vsi` on a VLAN interface give `Unrecognized command`.
    - `mpls l2vc` on a VLAN interface gives `Too many parameters`, and `vsi <name>` gives "The VSI does not exist".
    - The switch accepts `mpls l2vpn`.
- `ipv4-family` of a VPN instance accepted `apply-label per-instance`, `import route-policy`, and `export route-policy`. At `import route-policy`, the switch exited the view of `ipv6-family` with no error.
- `peer <address> enable` in `ipv4-family vpnv4` of BGP shows "This operation will reset the peer session. Continue? [Y/N]", also for a new peer of a new BGP process. The answer was N. Thus we did not test an L3VPN. In the MPLS guide of Huawei, a CloudEngine switch cannot be a PE (provider edge router).
- One commit had a MUX VLAN and MPLS together. However, in the MPLS guide of Huawei, you cannot use MPLS together with a MUX VLAN. No traffic went through them.

## EVPN over VXLAN

The switch had V200R005C00SPC800 and the `CE-LIC-VXLAN` license. `commit trial` committed EVPN on new VLANs with no ports. The next plan was empty, and the switch then restored the previous configuration.

- These lines print as sent:
    - `evpn-overlay enable` in the system view.
    - `bridge-domain <n>` with `l2 binding vlan`, `vxlan vni`, and an `evpn` view.
    - `interface Nve1` with `source` and `vni <n> head-end peer-list protocol bgp`. `source` accepts the address of a VLAN interface.
- `vxlan vni` shows `Info: Please disable dynamic ARP learning when the controller is used to deliver ARP entries`, and `interface Nve1` shows an `Info:` about M-LAG. The switch accepts the two lines.
- The switch rejects a VNI above 16000000: `The VNI must not be more than the maximum value(16000000)`. A bridge domain accepts 16777215. Route distinguishers and targets accept a 4-byte AS, `4200000000:3973`.
- The switch does not replace a `route-distinguisher` with a new one: `Route distinguisher is already configured`. `undo route-distinguisher <rd>` shows `All VPN targets of this EVPN instance and all EVPN address family-related configurations under BGP will be deleted. Continue? [Y/N]`. In the same candidate, the switch rejects the new route distinguisher: `Invalid configuration. the RD is under undo`.
- `peer <address> enable` in `l2vpn-family evpn`, and `undo peer <address> enable` in `ipv4-family unicast`, show `This operation will reset the peer session. Continue? [Y/N]`. `l2vpn-family evpn` prints `policy vpn-target`, its default. `peer <address> advertise-community` there gives `Unrecognized command`.
- `display vxlan vni` showed the VNI as `down` with no remote VTEP (VXLAN tunnel endpoint). A candidate accepted the removal: `undo interface Nve1`, `undo bridge-domain <n>`, and `undo evpn-overlay enable` after `undo bgp`.
- A bridge domain rejects a second `l2 binding vlan`, `the bridge domain has already been bound to VLAN`. It rejects a VLAN with a VLAN interface, `The VLAN has been configured to VLANIF` (in a candidate).

## ACLs

- CAUTION: Send the rules of an ACL and its binding to a service in one commit. A bound ACL with no rules denies all traffic, and also the session that binds the ACL.
- The switch does not remove an ACL that is bound to a service. It immediately rejects `undo acl number N` with "This ACL is being used.", also when the same candidate moved the binding before that. Circuit removes the ACLs that are not in use after the steps that release them.
- If you send an ACL rule with the number of a rule on the switch, the two merge. `rule 10 deny` after `rule 10 permit source A` gives `rule 10 deny source A`. Circuit first removes a changed rule.
- A source of one address prints its wildcard as `0`: `rule 5 permit source 192.0.2.1 0`.
- A rule of a layer 2 ACL (4000 and up) sent as `permit l2-protocol 0x0800` prints as `permit type ip`. `0x86dd` and `0x0806` print as `type ipv6` and `type arp`. The switch accepts the printed text. A port applies the ACL with `traffic-filter acl N inbound`. `traffic-filter inbound acl N` is not a command.
- The maximum length of the name of an ACL is 32 characters. The switch numbers the rules in steps of 5 (no proof).

### Traffic filters

On V200R005C00SPC800, `commit trial` committed these on a port that was not in use. The next plan was empty, and we then removed them.

- An ACL has a name, `acl name <name> advance`, and an ACL6 can have the same name, `acl ipv6 name <name> advance`. A port accepts one of each: `traffic-filter acl <name> inbound` and `traffic-filter ipv6 acl <name> inbound`. The two print with a space after them. `undo acl name <name>` removes an ACL after the port releases it.
- A layer 2 ACL and an IPv4 ACL on one port replace each other. After `traffic-filter acl <name> inbound`, `traffic-filter acl 4990 inbound` was the only one on the port.
- A rule prints a well-known TCP or UDP port as its name, also in an ACL6. `eq 179` prints as `eq bgp`, UDP 53 as `dns`, TCP 53 as `domain`, and UDP 123 as `ntp`. 22, 123 on TCP, and 443 stay numbers. `VrpAcls.PORT_NAMES` in the code has the full list, for the two families.
- A range of ports from 0 prints as `lt`, and a range up to 65535 prints as `gt`. A range of one port prints as `eq`. `range 0 65535` does not print.
- A rule accepts a protocol as a number. The test sent a rule for each number from 0 to 255:
    - An IPv4 rule printed 1, 2, 4, 6, 17, 47, and 89 as `icmp`, `igmp`, `ipinip`, `tcp`, `udp`, `gre`, and `ospf`.
    - An ACL6 printed 6, 17, 47, 50, 51, 58, and 89 as `tcp`, `udp`, `gre`, `ipv6-esp`, `ipv6-ah`, `icmpv6`, and `ospf`.
    - The two printed 0 as `ip` or `ipv6`, which is a rule for all protocols. Thus Circuit rejects 0. They printed all other numbers as numbers.
    - A port that was not in use accepted rules of 4, 41, 132, and 253 in the two families.
    - An ACL6 prints its addresses in capitals and keeps `/128`.
- The switch rejects a rule with the same match as a different rule: `The rule already exists`.
- The description of a rule is `rule <n> description <text>`, which prints after the rule. `undo rule <n> description` removes it, and `undo rule <n>` also removes it.
- A candidate also accepted `traffic-filter acl <name> inbound` in the view of a VLAN interface and of a VLAN. We did not test the effect of the line there.
- `cpu-defend policy` has `blacklist <id> acl <n>`, but no `filter`: `Unrecognized command`. The reference of Huawei does not give the effect of a `deny` rule in a blacklist.

## QoS

### Marking with MQC

MQC is the Modular QoS Command-Line Interface of Huawei. On V200R005C00SPC800, `commit trial` committed classifiers, behaviors, and policies on port 10GE1/0/48. The switch then restored the previous configuration.

- One traffic policy cannot have a classifier with an IPv4 ACL and a classifier with an IPv6 ACL: `If-match IPv6 ACL in traffic classifier ... and if-match IPv4 ACL in traffic classifier ... cannot be configured in one traffic policy`. A port accepted one policy for each family inbound, and `display traffic-policy applied-record` showed the two as `success`.
- `remark dscp` prints a value as its name when it has one: 46 as `ef`, 0 as `default`. 44 stays a number. Behaviors print in the sequence of their names. `if-match dscp`, `if-match ipv6 acl`, and `traffic-policy` on a port print with a space after them.
- The switch immediately rejects the removal of a policy that a port uses, or of a behavior or classifier that is in a policy: `The traffic policy has been used`. This is different from an ACL: the switch accepts the removal after the same candidate releases the item (in a candidate, which we then cleared). Circuit first releases the policies.
- Classifiers print in the sequence of their names. `if-match dscp 0` prints as `default`, and `if-match ipv6 dscp 1` prints as a number.
- `display current-configuration configuration traffic-policy` gives `Wrong parameter`.
- MQC sets the queue of a packet with `remark local-precedence <service class>` in a behavior, which prints with two spaces after it (committed with `commit trial`). `remark service-class` gives `Unrecognized command`.
- A behavior name of 42 characters gave `Wrong parameter`, and the switch accepted 24 characters (committed with `commit trial`).

### Classes and schedulers

On V200R005C00SPC800, `commit trial` committed these on port 10GE1/0/48. The next plan was empty, but not for the ports of the owner. The switch then restored the previous configuration. During the test of DRR (Deficit Round Robin) and shaping, no packet was in a queue.

- The defaults of a port do not print. `display qos configuration interface <port>` shows them:
    - The port trusts the outer 802.1p (`trust 8021p outer`) through `diffserv domain default`. `trust 8021p` with no other value gives `Incomplete command`.
    - For the packets that it sends, it writes the 802.1p from the queue (`phb marking 8021p : enable`), and keeps the DSCP.
    - It sends all 8 queues with PQ (Priority Queuing), the highest first. All queues are strict until you set a different mode.
- `display diffserv domain` shows the full mapping of each domain.
- The default domain puts DSCP n in the queue n / 8, and PCP n in queue n. It marks DSCP 12, 20, 28, and 36 yellow, and DSCP 14, 22, 30, and 38 red. All other DSCPs are green (no proof).
- A new domain starts with the mapping of the default domain, and prints only the lines that are different from it, with their color. A new `ip-dscp-inbound <n> ...` or `8021p-inbound <n> ...` replaces the previous line. The undo accepts the number with no other value, `undo ip-dscp-inbound 38`. With the class and color, it gives `Too many parameters`.
- The switch immediately rejects the removal of a domain that a port trusts: `The DiffServ domain cannot be deleted, because it has been used`. It accepts the removal after the port releases the domain in the same candidate.
- A port accepts `trust upstream <domain>`, `trust dscp`, and `qos phb marking 8021p disable`:
    - `undo trust upstream`, `undo trust`, and `undo qos phb marking 8021p disable` remove them.
    - `undo trust upstream <domain>` and `undo trust dscp` give `Too many parameters`.
    - `qos phb marking 8021p enable` gives `Unrecognized command`.
- A port that is bound to a domain without `trust dscp` trusts the outer 802.1p. `display qos configuration interface` prints `trust flag : outer 8021p` and `phb marking dscp : disable`. `display diffserv domain name <domain>` gives `Too many parameters` (V200R005C00SPC800, committed with `commit trial`).
- A port that trusts the DSCP uses the PCP for a packet without a DSCP (no proof).
- `qos drr 0 to 1 3 to 4` prints as sent, and `undo qos drr <list>` also removes the weights of its queues. The switch rejects a weight before its queue is in DRR: `Please change the schedule mode of the queue first`. Weights are 1 to 100, and 1, the default, does not print. `undo qos queue <n> drr weight` accepts no value. There is no WFQ: `qos wfq` gives `Unrecognized command`.
- `qos queue <n> shaping cir 20000 pir 20000` prints with `kbps` after each rate and a space at the end. If a rate is too low, the switch rejects it: `CIR value must be between 64 kbps and 100 gbps`. The undo is `undo qos queue <n> shaping`. With the rates, it gives `Too many parameters`.
- A queue has no depth: `qos queue <n> length` and `qos queue <n> buffer` give `Unrecognized command`. A candidate accepted `drop-profile <name>` with `color green low-limit 20 high-limit 50 discard-percentage 100`, and `qos queue <n> wred <name>` on a port.

### Rate limits

No packet went through the port during the tests.

The first test was in a candidate, with no commit:

- A profile polices inbound traffic: `qos car <name> cir <kbit/s> cbs <bytes>` in the system view, then `qos car inbound <name>` in the view of the port.
- The limit of outbound traffic is `qos lr cir <kbit/s> cbs <bytes> outbound`. `qos lr outbound cir ...` gives `Unrecognized command`.

The next test was the trial of the classes and schedulers:

- `qos lr cir 95000 outbound` prints as `qos lr cir 95000 kbps outbound`, and the switch selects a CBS (committed burst size) of 760000.
- A burst also prints with its unit. `qos lr cir 100000 cbs 125000 outbound` prints as `qos lr cir 100000 kbps cbs 125000 bytes outbound`. A CAR profile `qos car <name> cir 200000 cbs 250000` prints as `cir 200000 kbps cbs 250000 bytes`. The switch accepts the two printed lines. A profile without a burst prints as `cir 200000 kbps`, with no CBS. A port prints `qos lr` before `qos car inbound`.
- The switch does not remove a CAR profile that a port uses: `The QoS CAR template cannot be deleted, because it has been used`. Thus a plan removes a profile after the ports and LAGs release it. A candidate accepted that during a trial, and the plan against it was empty.
- A new CAR profile with the same name replaces the full previous profile, and also its burst. A new `qos lr` does the same (in a candidate).
- There is no rate for each address:
    - `qos car inbound source-ip-address range ... per-address cir ...` gives `Unrecognized command` in the system and VLAN views, and `Too many parameters` in the view of a port.
    - `ip car` gives `Unrecognized command`.
    - `car` in a behavior accepts `share`, which is one rate for all ports that have the behavior.
- A CAR profile accepts two rates and their bursts, but no action for a color (in a candidate, not committed):
    - It accepts `qos car <name> cir 100000 kbps pir 200000 kbps cbs 1250000 bytes pbs 2500000 bytes`. `green pass yellow pass remark-dscp af12 red discard` after them gives `Too many parameters`.
    - `car` with two rates in a behavior accepts `yellow pass service-class af1 color yellow`. There, `remark-dscp` and `remark dscp` give `Unrecognized command`.

## DHCP and router advertisements

### DHCP server

On V200R005C00SPC800, `commit trial` committed the pools. The next plan was empty, other than `dhcp enable`, which went into a candidate only.

- A VLAN interface accepts no `dhcp select global`, `dhcp select interface`, or `dhcp server enable`. The system view accepts no `dhcp server request-packet all-interface`. Each gives `Unrecognized command`. No line connects a pool to an interface.
- The switch uses the pool with the network that contains the address of the interface, or the address of the relay of the request. No client sent a request for an address. Thus we did not test this selection.
- The switch does not give the gateway or a reserved address to a client (no proof).
- An `ip pool` commits without `dhcp enable`. It prints `vpn-instance` first, then `gateway-list`, `network`, `static-bind` in the sequence of the addresses, `excluded-ip-address`, `lease`, and `dns-list`. `gateway-list` and `dns-list` have a space at the end.
- An exclusion of one address prints as only the address. A lease of one day, the default, does not print.
- The switch rejects an exclusion that includes the gateway: `The IP address has been configured as a gateway address`. It rejects a static binding of an address in `excluded-ip-address`: `The IP address has been configured as an excluded address`. It also rejects an exclusion that includes a reserved address (no proof).
- A gateway changes only after you remove the network: `Please delete all sections of the pool before modifying the gateway IP address`. `undo network` and `undo ip pool` ask a `[Y/N]` question. `vpn-instance` in a pool that has a network also shows one. If the gateway or the network of a pool changes, Circuit removes the pool and writes it again.
- These limits are in the code (no proof):
    - A lease of 999 days, 23 hours, and 59 minutes.
    - 8 DNS servers in a pool.
    - 64 characters in the name of a pool.
- A pool can be for the clients of a relay, on a network that no interface of the switch has. A trial committed one with `dhcp enable`, and it printed the same as other pools.
- The VLAN interface of a relay rejects `dhcp option82 insert enable`, `dhcp option82 rebuild enable`, and `dhcp relay information enable` with `Unrecognized command`.

### DHCPv6 server

DHCPv6 needs `dhcpv6 enable`. The test conditions are those of [services and management](#services-and-management).

- The name of a pool has a maximum of 31 characters and no `-`. `dhcpv6 pool <name>` rejects a name with a `-` (`Wrong parameter`), and accepts `ctest_pool6`.
- `address prefix` accepts a prefix up to a /127 (a /128 gives "None valid address"). Pools must not overlap. If you send a new prefix for a pool that has one, the switch rejects it: "The prefix overlaps with another prefix in pool".
- `excluded-address` accepts addresses in the prefix, with a maximum of 1024: "It is up to the max number 1024".
- `prefix-delegation` gives `Unrecognized command`.
- The VLAN interface prints `dhcpv6 server <pool>` with two tabs after it. The pool prints its last `dns-server` with a space.

### Router advertisements

The test conditions are those of [services and management](#services-and-management).

- They start with `ipv6 nd ra halt disable`.
- `ipv6 nd ra max-interval` accepts 4 to 1800 and prints as `ipv6 nd ra Max-interval`. 600, the default, does not print. The minimum interval is a third of the maximum interval (no proof).
- `router-lifetime` accepts 0 to 9000 and prints also at 1800.
- A prefix has the two lifetimes, `ipv6 nd ra prefix <prefix> <valid> <preferred> [no-autoconfig]`. Its undo accepts the prefix with no other value.
- Without `ipv6 nd ra prefix default no-advertise`, the switch announces each IPv6 network of the interface. With this line, the switch does not announce those networks. The line prints last.
- `ipv6 nd ra dns-server` and `ipv6 nd ra dns-suffix` give `Unrecognized command`.

## Users and logins

- The switch rejects the name `admin` for a local user.
- `apply --secrets` sends again each line that holds a secret, and also the passwords of the local users. If a password is one of the last ten of the user, the switch rejects it, and Circuit then discards the full candidate. If no password changed, do not use the option.
- `undo ssh server key-exchange <algorithms>` gives "Too many parameters", because `undo ssh server key-exchange` accepts none. `hmac` does the same. Circuit removes `cipher` with the same method, but we did not test an undo of only `cipher`.

### SSH keys

These are from V200R005C00SPC800.

- The switch accepts only RSA, DSA, and ECC (ECDSA) keys: `display ed25519 peer-public-key` gives `Unrecognized command`. Circuit sends only the RSA key of a user. We did not test an ECDSA user key.
- `rsa peer-public-key <name> encoding-type openssh` accepts the text of the key in `public-key-code begin`. A full RSA 4096 key on one line gives `Total length of input over the allowed length`. The switch accepts lines of 200 characters and joins them.
- After a commit, the text prints in lines of 80 characters, before `telnet server disable`. At its end is ` rsa-key`, a comment that the switch adds.
- A user has one key, `ssh user <user> assign rsa-key <name>`. `undo ssh user <user> assign rsa-key` releases it, without the name. With the name, the undo gives `Too many parameters`.
- `authentication-type all` accepts the key or the password.
- If no user has the key, `undo rsa peer-public-key <name>` shows no question. If the key is on the switch, a second `rsa peer-public-key <name>` shows `Do you really want to replace it? [Y/N]`.

### Logins through servers

On V200R005C00SPC800, the tests used servers that the switch could not connect to.

- The switch does not remove the default domain of the administrators while an administrator has a session, and Circuit has one. `undo domain` gives `There are online users in the domain`, also after `undo default-domain admin` in the same candidate. Thus Circuit makes no domain. It gives its schemes and servers to `default_admin`, the default domain of the switch. Later, Circuit removes them from that domain.
- When the switch gets a line that points to a scheme, it checks the line immediately. Before the scheme is on the switch, `cmd recording-scheme circuit` gives `The recording scheme does not exist`.
- To release a scheme, a server group, or its level from a domain, send only the keyword, `undo radius server group`. With the name, the undo gives `Too many parameters`. The undo of `cmd recording-scheme` also has no name.
- The undo of a primary RADIUS server accepts only its type, `undo radius server authentication`. With its address, it gives `Incomplete command`. The undo of a secondary server has its address, port, source, and `secondary`, without its key.
- Servers print in the sequence in which you added them. Thus a change sends them all again. A candidate accepted a change to a group in use, but there was no commit of it.
- Keys print as `shared-key-cipher %^%#...%^%#` and `shared-key cipher %^%#...%^%#`, and the read redacts them. A TACACS+ server on port 49 prints without the port.
- With `authentication-mode local radius` or `local hwtacacs`, a user of the switch logs in with its password immediately.

These facts have no proof:

- `authentication-mode local radius` first checks the users of the switch, and sends each other name to the servers. The switch sends requests to the servers in the sequence in which you added them.
- `user-name domain-excluded` sends the name that the user typed, without the domain.
- If the server does not reply, `authorization-mode local hwtacacs if-authenticated` keeps the level of the domain for a user that the server accepted.
- `adminuser-priority` is the level of a user that a server accepts, unless the server sends a level.

### Command levels

On V200R005C00SPC800, `commit trial` committed test users of levels 1 and 2. The next plan was empty, and the switch then restored the previous configuration. A change and the removal went into a candidate.

- `command-privilege level <level> view <view> <command>` sets the level of a command for the full switch:
    - `display` commands are in the view `global`, the commands of the user view are in `shell`, and those of the system view are in `system`.
    - `view shell display current-configuration` gives "The authorized command does not exist". `display command-privilege` is not a command.
- The switch prints each line as sent, after the SSH settings. The lines are in the sequence of the commands, then of the views. The switch also prints a level that is the same as the default level of the command. A new level replaces the previous level. `undo command-privilege view <view> <command>` restores the default level of the command, and the switch also accepts the undo with `level <level>`.
- The level of a command also applies to the longer commands that start with it. Level 1 could run `display current-configuration interface Vlanif98` and `display configuration commit list verbose`. The switch rejected `telnet ipv6` and `stelnet ipv6` from level 1.
- `display logbuffer` and `display trapbuffer` show no typed commands. After a failed console login, the name and address print as `**`. After an SNMP failure, the user name prints. `display saved-configuration` prints the same hashes as the running configuration, and the same ciphers that a person can decrypt.
- When a user runs a command above their level, the switch rejects it: "Error: No permission to run the command." Before that, it rejects a line that does not parse. Thus `telnet` with no other value gives `Incomplete command` for each level. To find if a level is high enough, send a full command.
- By default, level 1 can run `telnet`, `stelnet`, and `local-user change-password`. Level 2 can also run `stelnet` of the system view.
- By default, the switch rejects these from level 1: `display current-configuration`, `display saved-configuration`, `display logbuffer`, `display trapbuffer`, `display configuration commit list`, `display snmp-agent sys-info`, and `screen-length`. Thus the output of level 1 stops at `---- More ----` on each page, unless `| no-more` is at the end of the display command.
- By default, the switch rejects these from level 2: `capture-packet`, `ftp`, `tftp`, and, in the system view, `sftp`, `scp`, `aaa`, `user-interface`, and `snmp-agent`.
- The system view has no Telnet client: `telnet <address>` there gives `Unrecognized command` at the address.
- If an administrator set the password of a user, each login of that user shows "The initial password poses security risks." It then shows "The password needs to be changed. Change now? [Y/N]". This occurs for each level.
- During a trial, a `commit` of level 2 with an empty candidate printed no text and added no commit. The trial continued, and the rollback occurred at its end.

## Services and management

On V200R005C00SPC800, the tests used VLAN interfaces of new VLANs with no ports, port 10GE1/0/48, and a VRF. `commit trial` committed the lines, the next plan was empty, and the switch then restored the previous configuration. A change and the removal went into a candidate.

- `ipv4-family` of a new VRF enters a view. The next line went into that view, where `dhcpv6 pool` gave `Unrecognized command`. Thus Circuit exits the view. `ipv6-family` also enters one.
- `dns proxy enable` and `dns relay enable` give `Unrecognized command`: the switch answers no DNS queries.
- There is no PKI: `pki realm` gives `Unrecognized command`.
- There is no web interface:
    - `http` is the view of RESTCONF. Thus `http server enable` gives `Too many parameters`.
    - A candidate accepted `service restconf` and `server enable` there, and then rejected `secure-server enable`: "Non secure HTTP server is already enabled".
    - The `http` view has no `acl`. The system view accepted that line, and it entered ACL 2000.

### Services in a VRF

`commit trial` committed these, and the next plan was empty. The removal went into a candidate.

- These print as sent, and their undo includes their VRF:
    - `ntp unicast-server <address> vpn-instance <name>`
    - `dns server <address> vpn-instance <name>`
    - `info-center loghost <address> vpn-instance <name> level <level> port <port>`
    - `radius server authentication <address> <port> vpn-instance <name> [source ip-address <address>] shared-key-cipher <key> [secondary]`
- `dns resolve` enables the resolver.
- An IPv6 address or DNS server in a VRF needs the IPv6 family of the VRF: "The VPN instance IPv6 address family has not been configured". That is `ipv6-family`, which has no route distinguisher and prints with a space after it.
- With `ipv6-family`, these print as sent: the IPv6 address of a VLAN interface, `ipv6 route-static vpn-instance <name> ...`, and `dns server ipv6 <address> vpn-instance <name>`.
- `snmp-agent protocol vpn-instance <name>` answers SNMP in only that VRF. The line went into a candidate only.
- `ssh server-source -i <interface>` binds SSH to one interface. It also went into a candidate only. That line shows "SSH server source configuration will take effect in the next login. Do you want to continue? [Y/N]".

### SNMP

- When SNMP is on, the switch prints its engine ID, `snmp-agent local-engineid`, which it makes from its MAC. The plan ignores that line. The switch prints each SNMPv3 user as an `snmp-agent usm-user v3 <name>` line with no settings, before the settings. The render writes that line too (V200R005C00SPC800).
- The switch asks for each SNMPv3 password two times, as a question on the screen. `authentication-mode` must come before `privacy-mode`.
- An SNMPv3 key prints as `cipher %^%#...%^%#`, and a person can decrypt the key from that text. The read redacts each value after `cipher`, the same as for a password.
- When you send `snmp-agent group v3 <group> ... acl N` again with a different ACL, the new binding replaces the previous binding.
- A trap receiver, `snmp-agent target-host trap address udp-domain <address> [udp-port <port>] params securityname <user> v3 privacy`, prints as sent. `snmp-agent trap enable` prints after the users.
- The undo of a receiver has no version: with `v3 privacy`, it gives `Too many parameters`.
- A community prints as `securityname cipher %^%#...%^%#`, and its receiver has an undo only with the community as you typed it. `cipher <redacted>` gives "The specified target host does not exist", and no community gives `Incomplete command`.

### Logs and alarms

- When you send the line of a log host again, it changes only the options that it gives. `info-center loghost A port 514` after `level informational` keeps the level. Thus, if a change removes an option of a log host, Circuit first removes the log host. The undo accepts the address with no other value, `undo info-center loghost A`. With `level ...` after it, the switch rejects the undo with "Too many parameters".
- These logging defaults do not print:
    - `level debugging` and `port 514` of a log host.
    - The level `debugging` of the log files (channel 9).
    - `info-center max-logfile-number 200`. The file count is 3 to 500.
- Each log host line shows the warning "non secure syslog protocol", and the switch accepts it.
- `undo info-center source default channel 9` disables the default source of the log files and prints as that line. `info-center source default channel 9` restores it. Circuit removes only the level: `undo info-center source default channel 9 log level`.
- A log host with TLS, `transport tcp ssl-policy <name>`, needs the policy first ("The SSL policy name is invalid"). `trusted-ca load pem-ca` and `crl load pem-crl` of the policy accept only a file on the flash: "The file to be loaded does not exist in flash:/security/".
- The severity of an alarm prints with an uppercase first letter, `alarm hwOpticalUnAuthorized severity Warning`, in the `alarm` view. A new severity replaces the previous severity.
- `undo alarm` is not a command. `undo alarm <name> severity` accepts no value, and the switch removes the view when it is empty.
- An alarm from before the change keeps its previous severity in `display alarm active`.
- An unknown alarm name gives "Wrong parameter".

### sFlow, NetStream, and NQA

- sFlow samples on each port, with `sflow sampling rate N`, and the minimum N is 4096. The default is 8192, and if you write 8192, it stays as written. A port can point to a collector only when the collector is in the configuration of the switch. Until then, the switch rejects the line with "collector does not exist".
- `netstream export ip version 9` and `netstream export ipv6 version 9` (NetFlow v9) print with a space after them. Each family accepts a maximum of two hosts: "has reached the upper limit (2)".
- `netstream timeout ip active` accepts 1 to 60 minutes, and `inactive` accepts 5 to 600 seconds. 30 and 30, the defaults, do not print.
- A port accepts `netstream inbound ip`, `netstream inbound ipv6`, and `netstream sampler random-packets <1 to 65535> inbound`. The undo of the sampler is `undo netstream sampler inbound`. With `random-packets`, it gives `Wrong parameter`.
- The documentation of Huawei does not list NetStream for the CE6855HI, but a CE6855 committed the lines. No packet went through a monitored port.
- The name of an NQA (Network Quality Analysis) test accepts `_` but not `-` ("includes invalid character"), and a maximum of 32 characters. `start now` prints in the test.
- If an NQA test runs, a change shows "modifying any test parameters will cause the test to stop running. Continue? [Y/N]". The switch does not delete the test: "The test is in progress, and it cannot be deleted". `undo start` stops it.
- `undo source-address` of an NQA test accepts no `ipv4`: `Too many parameters`.
