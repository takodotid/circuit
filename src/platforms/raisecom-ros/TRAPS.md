# Raisecom ROS traps

These traps are from a RAX721 with ROS 6.5.2 (product version P300R003C00). In this file, "the guide" is the public guide of Raisecom. The guide is for P200R003 and is different in some parts.

## The CLI

- The switch applies each command immediately. Only `write` saves the configuration.
- The SSH server has only an `ssh-rsa` host key. Thus the adapter accepts only that type of host key. Of the other adapters, only the VRP adapter does the same. For the key exchange, the cipher, and the MAC, the two sides continue to negotiate modern algorithms.
- An SSH login immediately after the previous login frequently had a timeout at the handshake. A login approximately 15 seconds after the previous login did not have a timeout.
- The serial console was not tested. No cable connected the console of the RAX721 to a jump host.
- The dump of `show running-config`:
    - If you do not send `terminal page-break disable` first, the dump stops near the middle and shows no error.
    - After that command, the dump can also stop before its end. Three reads in sequence of a switch without changes gave plans of 62, 0, and 158 commands.
    - On a path that loses packets (5 to 25% loss, #86), a TCP retransmission can stop the dump for some seconds.
    - Thus the read waits until the dump ends at the prompt. It waits a maximum of 30 seconds without output, and a maximum of 150 seconds in total.
    - If the dump does not end at the prompt, Circuit reads it again. After three tries, the read fails. Circuit does not plan against a part of the configuration.
    - The dump always prints lines that no person configured. Examples are `recv-mode`, `mpls te periodic-flooding`, `spanning-tree region-configuration`, `interface NULL`, and `ip rarp`. Circuit ignores them.
    - The lines `System time`, `System up time`, and `Boot times` change on a switch that has no configuration change. Circuit removes them.
- The switch runs a `?` that a script sends. One time, it applied an address with a /8 mask.
- If you press Tab after a word that the CLI does not know, the switch replies `Error input`. The result is the same as when you send the line.
- To find if a keyword is available, send the full line with an unknown word at its end:
    - The caret below `Error input` marks the end of the text that the CLI accepts. The switch does not apply the text before the caret.
    - The caret also shows a range, because it marks a value that is out of range.
    - If the last value of a line is free text, the switch accepts the unknown word as that value and applies the line. `ip as-path access-list 1 permit _64496_ zzqq` set a list, and `key-chain zzqq` made a key chain.
    - The caret also finds keywords one letter at a time. If a keyword starts with `a`, the caret for `ipv6 nd ra a zzqq` is after the `a`.
    - In the view of a profile, the switch can apply a letter and an unknown word. In a flow-queue profile, the switch replied `Set successfully.` to `d zzqq` and set a description. Use full keywords there.
- An answer can come after you send the next line. Then the first line shows no answer, and the next answer is for the two lines. Before you send the next line, wait for the prompt.
- Some answers that reject a line have no error word. The apply fails on each of these answers:
    - `IP address overlaps with configured interface.`
    - `Malformed community-list value.`
    - `Parameter is error.`
    - `Route target is illegality.`
    - `Can't find community-list.`
- If the switch rejects a block header, the CLI stays where it was. An example is a route-map with a name that is too long. The next `exit` then closes configuration mode, and one more `exit` ends the session.
- Some commands have an unusual syntax: `terminal page-break disable`, `telnet-server disable`, `ip rarp server disable`.
- `portswitch`, `switchport trunk allowed vlan`, and `switchport mode` tell you to enter `y`. Without the `y`, they have no effect:
    - `portswitch` also does this on a port that is a switched port before the command.
    - A command that needs no confirmation is different. If a port changes from access mode, the switch immediately replies `Set successfully` to `switchport mode trunk`. If you then send a `y`, the switch replies `Error input`.

## Users and access

- You cannot remove the factory account `raisecom` or change its service type. Circuit writes only its password. Declare the account in the project. If the project does not have it and the configuration of the switch shows it, each plan sends `no username raisecom`.
- The factory SNMP communities stay after hardening, and `private` can write. The render removes the two communities.
- Configuration mode rejects `hostname <name>` (`Error input`). Only the `#` prompt accepts it. Thus the plan closes configuration mode before it sends the hostname. The hostname prints with the `enable_mode` lines. A hostname that is not set does not print, and the switch then sends `Raisecom` as its LLDP system name.
- Users and the privileged password:
    - Configuration mode also rejects `user name <user> password <password>` and `enable password`. The answer is `Error input`, with the caret after `u` or `en`.
    - The `#` prompt accepts a user. `user login`, `radius`, and `tacacs-server` are also there.
    - In the guide, `enable password` is also at the `#` prompt. If the line does not have `cipher`, the switch tells you to enter the password two times. No person sent this line to a switch in service.
    - They print with the `aaa_mode` and `enable_mode` lines.
    - `no username <user>` removes a user. The switch rejects `no user name <user>` at the name.
    - You cannot set a `service-type` for a new user here. The switch rejects `user <user> service-type ssh` at `service-type`.
    - Thus the plan sends users and the privileged password at the `#` prompt, the same as the hostname.
- `user login` is one setting for all types of access. The guide gives no privilege level for a user that a RADIUS or TACACS+ server accepts.
- `ssh2 server authentication` sets one method for all users, and `password` is the default. In the guide, the public key of a client has a name, but no user. Thus Circuit rejects `ssh_keys`.
- NETCONF always replies on port 830, and `show ssh2 server` shows `Netconf state : Enable`. ROS 6.5.2 has no line that disables it, thus Circuit does not change it:
    - Configuration mode accepts `netconf enable` and no word after it.
    - The switch rejects `netconf disable` at `disable`, `no netconf` at `conf`, and `ssh2 server netconf` at `netconf`.
    - At the `#` prompt, `netconf` accepts only a word in `auto-w`.
- ROS 6.5.2 has no web server (`ip http`, `http`, `https`, `web`) and no certificate store (`pki`, `crypto`, `ssl`). The switch replies `Error input` to each.

## SNMP, logs, and time

- An SNMPv3 user prints as localized keys, `authkey sha <hex> privkey  aes128 <hex>`. A person can authenticate with these keys as with the passphrase, thus the read redacts them. An access group prints a `notify internet` that no person set. `no snmp-server group user <user> usm` removes the group of a user.
- `snmp-server access-list 1001` adds a list to `1000` and does not replace it. SNMP then uses the two lists. The plan binds the new list first and then sends `no snmp-server access-list 1000`. Thus SNMP always has a list. The sources that are only for SNMP are in access-list 1001.
- A trap receiver is `snmp-server host <address> version 3 authpriv <user>` or `... version 2c <community>`:
    - If the port is not 162, `udpport <port>` comes after that. Port 162 does not print.
    - The address of an IPv6 receiver prints in capitals, `2001:DB8::162`.
    - A community prints as clear text, thus the read redacts it.
    - `show snmp config` shows that, by default, traps are enabled.
    - `no snmp-server host <address>` removes a receiver. If you also send the remaining part of the line, the caret marks `version`.
- `logging host <ip>` accepts a level by name (`warnings`) or by number, and a port as `udpport <n>`. The level comes first:
    - The switch replies `Error input` to `logging host <ip> udpport <n> warnings`, and also to `port` and `udp-port`.
    - The level prints as a number. Level 6 and port 514 do not print. An example is `logging host 192.0.2.50 4 udpport 5140`.
    - A second `logging host` for the same address replaces the first one. `no logging host <ip>` removes it with all levels and ports.
- The switch replies to NTP queries, at stratum 3, when only `ntp enable` and `ntp server` are set. The guide has one setting for a server, `ntp refclock-master`. This setting supplies the clock of the switch. The switch rejects `ntp server` together with it.
- ROS 6.5.2 has no sFlow, NetFlow, or IPFIX. The switch replies `Error input` to each.
- `show sla` shows operations of Ethernet (Y.1731), MPLS, and TWAMP. It shows no operation of ICMP echo.

## LLDP

- By default, LLDP is disabled.
- `show lldp remote` makes port names shorter (`TGE1/3/3`, `100GE1/1/4`) and adds spaces to its columns. Thus a system name with a space is not clear. The read uses `show lldp remote detail`, which gives the full name of each port. There, a long value continues in the middle of a word, on a line that starts with spaces.
- A Junos neighbor sends its SNMP index as its port, `PortId: 520`, and its description as `PortDesc`. It sends the name of the port only when it has the setting for that (refer to the Junos traps). The read keeps the number, which matches no `link`.

## Ports and LAGs

- If you change the speed or the duplex of a port and then set auto again, the port continues to print `speed auto` and `duplex auto`. Auto continues to be the default. The switch replies `Error input` to `no duplex auto`.
- You cannot disable the out-of-band port `fastethernet 1/0/1`. The catalog does not contain this port.
- A LAG is `interface port-channel N`. LACP is its default and does not print. A static LAG prints `mode manual`. The LAG accepts layer 2 settings only after `portswitch`. To add a port to a LAG, send `portswitch` and then `port-channel N`.
- `no portswitch` tells you to enter `y`, the same as `portswitch`. If the plan made a port a switched port, the port stays a switched port when the config no longer uses it. The plan does not show this, because it ignores `portswitch` lines.
- A port without `portswitch` is a routed port (`Route Port` in `show interface`) and accepts `ip address`:
    - `no portswitch` shows `All subinterfaces will be deleted by this configuration, Please input 'y' to confirm`.
    - If a port on the device has `portswitch`, the plan sends `no portswitch` before it gives the port an address.
- `rate-limit ingress|egress cir <kbit/s> [cbs <kB>]` limits a port or a LAG:
    - Without `cbs`, the switch uses a burst of one second at the rate, with a maximum of 4096 kB. It prints no `cbs`. A `cbs` with that same value also does not print.
    - `cir` accepts 0 to 100000000, and `cbs` accepts 0 to 4096.
    - If the rate is above the speed of the port, the switch replies `Exceed the actual bandwidth of the interface.` This answer has no error word. Thus the apply also fails on `Exceed`.
    - `no rate-limit ingress` accepts no rate.

## VLANs

- `create vlan <list> active` has all VLANs on one line. `no vlan <id>` removes a VLAN, and `no create vlan` does not. A change creates only the new VLANs and removes each VLAN that is not in the config.
- There is no bridge interface: the switch replies `Error input` to `interface bridge`. `interface vlan <id>` accepts no second tag. Thus no VLAN interface ends an inner VLAN.
- QinQ is `dot1q-tunnel` on an access port. It prints with a space at its end. The outer tag is 0x8100, which is the default and does not print.
- The TPID of a port is `tpid 88a8`, in hex without `0x`:
    - The switch replies `Error input` to `tpid 0x88a8`. `no tpid` removes the TPID. The switch rejects `no tpid 88a8` at the value.
    - `show interface` then shows `TPID 0x88a8`, but `show dot1q-tunnel` continued to show 0x8100 for the port.
    - The guide sets the TPID on a port, not on a LAG. A trunk and a QinQ port accepted it.
- VLAN translation is `switchport vlan-mapping both outer <from> translate <to>` on a trunk. It prints with two spaces at its end. `no switchport vlan-mapping both outer <from>` removes it. If that line also has `translate`, the caret marks that word.
- Private VLANs:
    - They are `private-vlan primary vlan N` and `private-vlan isolated vlan N`, with one line for each VLAN. All community VLANs print on one line, `private-vlan community vlan 3992-3993`. `private-vlan association <primary> <secondaries>` connects them.
    - A host port is `switchport mode private-vlan host` with `switchport private-vlan host-association <primary> <secondary>`. A new host-association replaces the previous one.
    - A promiscuous port is `switchport mode private-vlan promiscuous` with `switchport private-vlan mapping <primary> <secondaries>`. A trunk also accepts the mapping. The switch replies `Error input` to `switchport private-vlan trunk`.
    - The line that removes the mapping, the host-association, or the association has its keyword and only the primary VLAN. If the line also has the remaining values, the caret marks them.
    - The switch rejects `no switchport mode`. `switchport mode access` ends the two modes.
    - Ports that were not in service accepted these lines, their change, and their removal, and the switch printed them. However, no frame went through the ports. The guide does not tell if a trunk or a VLAN interface can connect to an isolated host. Thus Circuit sends private VLANs only with `--experimental`.

## Spanning tree and storm control

- By default, spanning tree is disabled. It runs MSTP:
    - The edge setting of a port is `spanning-tree edged-port force-true`, `force-false`, or `auto`. The default is `auto`, which automatically finds edge ports. The switch rejects `no` before this line.
    - Root guard is `spanning-tree rootguard enable`, and `... disable` removes it.
    - The priority of a port prints as `spanning-tree instance 0 priority N`, and `no spanning-tree instance 0 priority` removes it. The priority of the switch was not tested.
- BPDU guard is one setting for the full switch, `spanning-tree bpduguard enable` or `disable`, and it guards all edge ports:
    - No line with `no` removes this setting, and a port has no setting for it.
    - In the guide, BPDU guard disables an edge port when the port receives a BPDU.
    - On a switch in service, only the syntax was tested. Thus Circuit sends BPDU guard only with `--experimental`.
- A port has two path costs: `spanning-tree inter-path-cost` in the MST region, and `extern-path-cost` out of it. Circuit rejects `stp.cost`.
- Storm control operates only after `storm-control detection enable`:
    - It accepts `broadcast`, `multicast`, and `dlf` (unknown unicast), from 1 to 262143 pps.
    - The switch rejects `unknown-multicast`, which is in the P200 guide. Thus it is not known which multicast frames `multicast` limits, and Circuit rejects it.
    - `no storm-control dlf` accepts no number.
    - The switch replies `Error input` to `no storm-control mode`. The modes are `kbps` and `pps`. The default is `kbps`, which does not print. To change from `pps`, set `kbps`.

## Protection of ports

- Port security operates only on a switched port. On a port without `portswitch`, the switch replies `Error input` to `switchport port-security`:
    - The maximum is 1 to 1024. The default is 1024, which does not print.
    - At the limit, the port discards frames (`protect`). The addresses that the port learned expire after 5 minutes.
    - `no switchport port-security maximum` accepts no number.
- DHCP snooping is disabled for the switch and enabled for each switched port. Thus `ip dhcp snooping` enables it on all switched ports at the same time. On a switch in service, only the syntax was tested. `ip dhcp snooping trust` on a port prints as sent, and `no` before it removes it.
- ARP inspection is `ip arp-inspection dhcp-snooping` for the full switch. It compares ARP with the bindings that DHCP snooping learns:
    - It operates in all VLANs. `show ip arp-inspection` shows `Protect Vlan : 1-4094`, and the switch replies `Error input` to `ip arp-inspection vlan`.
    - Each port is untrusted until `ip arp-inspection trust`. This line prints as sent, and `no` before it removes it.
    - The switch in service only parsed the line for the full switch. Thus Circuit sends ARP inspection only with `--experimental`.
- IP source guard is one setting for the full switch. `ip verify source` uses the bindings that a person writes, and `ip verify source dhcp` uses the bindings that DHCP snooping learns:
    - `show ip verify source` shows each port as untrusted until `ip verify source trust`.
    - When it is enabled, a port discards IP packets from a host that has no binding. Thus, if a port in service is not trusted first, IP source guard stops its traffic.
    - It examines no ARP and no MAC address. Circuit rejects `bound_to`.
- There is no RA guard. `ipv6 nd snooping` enables ND snooping on the switch, a VLAN (`vlan N` opens its view), or a port. On a port, it accepts `trust` and `check rs`, but no word for router advertisements.

## Access-lists

- You cannot change an access-list while a service uses it: `ACL 1000 is in use`. Circuit first unbinds all the services that use it. After the change, it binds them again. `no ssh2 access-list` must have the list number.
- The description of an access-list is one word. The switch replies `Error input` to a space.
- A new access-list rule does not replace a rule with the same number. The switch replies `Set unsuccessfully.` and keeps the previous rule. Thus Circuit removes the previous rule first. The answer to `no rule N` comes after one second or more.
- The name of a list, `access-list N name <name>`, has a maximum of 32 characters. All lists use the same set of names:
    - The switch replies `Acl name has existed.` to a second list with the same name. This answer has no error word. The CLI stays in configuration mode, which rejects the rules after it.
    - The line that removes a list has its number. The switch rejects `no access-list N name <name>` at `name`.
- A MAC access-list is `access-list 3000` and higher:
    - The ethertype of a rule is in hex without `0x`. The switch rejects `0x86DD` with `The EtherType is INVALID!`, and `2054` is 0x2054, not ARP.
    - `0800` and `0806` print as `ip` and `arp`. A different ethertype prints as `86dd ffff`.
    - `filter ingress access-list N` binds the list to a port. This line has no answer, and that is the same on a port without `portswitch`.
- You cannot change a MAC access-list while a port uses it as a filter: `ACL 3000 is in use, and it can not be modified or destroyed`. Each port has its list, 3001 and higher, from the position of the port in the catalog. The plan unbinds the port, changes the list, and binds the port again.
- Extended access-lists:
    - An extended list is `access-list 2000` to `2999` for IPv4 and `7000` to `7999` for IPv6.
    - `6000` and higher is a standard IPv6 list, `4000` is MPLS, `5000` is user-defined, and `8000` and `9000` are advanced.
    - A rule is `rule N permit|deny <protocol> <source> [<port>] <destination> [<port>]`. An IPv4 source is an address and a mask. An IPv6 source is a prefix, which prints in capitals. A rule accepts no description.
    - A rule accepts one port: the switch replies `Error input` to `eq` and `range`. A rule with a port must have `tcp` or `udp` by name, because the switch rejects `6 any any 22` at the port.
    - An IPv4 list printed protocols 1, 2, 6, and 17 as `icmp`, `igmp`, `tcp`, and `udp`. It printed all other numbers from 3 to 255 as the number.
    - An IPv6 list printed 6, 17, and 58 by name, and all other numbers from 1 to 255 as the number. The two lists reject protocol 0 at the protocol with `Error input`.
    - One list accepted 253 rules.
    - The plan of Circuit sent lists by number, and the plan after the read was empty. A port that was not in service accepted the lists. A port accepts an IPv4 list and an IPv6 list together.
    - If the match of a rule is the same as that of a different rule, the switch replies `Conflict with previous rule of current ACL.` This answer has no error word.
    - No traffic went through a list. Thus it is not known if the firmware accepts a packet that no rule matches. Circuit ends each list with `rule 65535 permit ip any any`, or with `ipv6`. If a rule before it matches all packets, Circuit does not write that last rule.

## Addresses, routes, and VRFs

- A VRRP group is enabled when it has an address. It preempts, unless you set `no vrrp N preempt`. `no vrrp N ip <address>` removes the full group.
- A loopback is `interface loopback N`, 1 to 1024. The switch rejects `interface loopback 0`.
- The switch rejects an address that overlaps the address of a different interface: `IP address overlaps with configured interface.`
- `no ip address <address>` removes an address. Without the address, the answer is `Incomplete command`. With the mask, the caret marks the mask.
- A route has its interface after the next hop, `ip route <prefix> <mask> <next hop> tengigabitethernet 1/3/24` or `... vlan 3999`. It prints with a space at its end:
    - The switch rejects a LAG or a loopback there. It also rejects an interface without a next hop, but not `null 0`, which prints as `NULL 0`.
    - The switch rejects a route through a VLAN interface that is not there at that time. Thus the plan adds routes after the interfaces.
    - The switch replies `Set successfully.` to `no ip route <prefix> <mask> <next hop>`, but keeps a route that has an interface. Thus the line that removes the route also has the interface.
- A VRF is `ip vrf <name>`, which prints with no other line and with `!` after it:
    - It accepts no description: the switch replies `Error input` to `description` there.
    - `ip vrf forwarding <name>` adds an interface to the VRF. The switch replies `All IP related configurations on this interface are removed.` and removes them. Thus the plan sends the IP settings of the interface again after that line.
    - `no ip vrf forwarding` accepts no name. If you write one, the caret marks it.
    - A route in a VRF is `ip route vrf <name> ...`.
- uRPF is `ip urpf strict` or `ip urpf loose` on an interface, and `ipv6 urpf` is the same. Each prints as sent:
    - The switch rejects `no ip urpf loose`, with the caret at `loose`. Thus the line that removes uRPF is `no ip urpf`.
    - That line did not run, because the switch restarted before it got the removal. Thus Circuit sends uRPF only with `--experimental`.
- No setting enables or disables IPv6 router advertisements:
    - `ipv6 nd ra` accepts `hop-limit`, `interval` (4 to 1800), `managed`, `other`, `prefix <prefix> <valid> <preferred> [no-autoconfig]`, `router-lifetime` (0 to 9000), and `advlinkmtu`.
    - `managed` and `other` print as `managed-config-flag` and `other-config-flag`.
    - `show ipv6 nd ra` showed them as `off` on a VLAN interface that had an IPv6 address and each of these settings. No interface with IPv6 was up. Thus the test did not show if an interface sends advertisements.
    - Thus Circuit rejects `ipv6_ra`. It also rejects an IPv6 address, because the interface could then send advertisements that no person set.

## BFD

- OSPF BFD is `ip ospf bfd` on the VLAN interface. It prints as sent, and `no ip ospf bfd` removes it.
- A BFD session monitors a static route:
    - `bfd N bind peer-ip <next hop> interface vlan <V>` opens the view of the session, and `session enable` starts the session there. It prints below `!command in bfd_template_mode`, with an indentation before `session enable`. `no bfd N` removes it.
    - The route is `ip route <prefix> <mask> <next hop> track bfd N` and prints `track bfd-session N`. `no ip route <prefix> <mask> <next hop>` removes the route. This line is the same if the route tracks a session. A route accepts the number of a session that is not there at that time.
    - Only one session binds to a peer. The switch replies `Error input` to the `session enable` of a second session. Thus Circuit removes the previous session before it makes the new one.
- BFD timers are global: `bfd detect-multiplier N`, `bfd send-interval N`, and `bfd receive-interval N`. `send-interval` accepted 10 and rejected 300 and 99999. Thus its unit and its range are not known. Circuit rejects `routing.bfd` here.

## OSPF

- The OSPF settings of an interface are on the interface: `ip ospf cost`, `ip ospf network ptp`, `ip ospf passive-interface enable`. To remove the passive setting, send `... disable`, not `no`.
- Timers and priority:
    - The hello interval of a link prints only when it is not the default of the link. The default is 10, or 30 on an NBMA link.
    - The dead interval prints only when it is not four hello intervals. Priority 1 does not print.
    - `ip ospf network` sets the hello interval and the dead interval to the defaults of its type. Thus the plan sends them again after it.
    - If a dead interval was set before the new type, it stays as the wait interval and prints as `ip ospf wait-interval N`.
- An NBMA link is `ip ospf network non-broadcast`, with each neighbor as `neighbor <address>` in the process.
- There is no point-to-multipoint link: the switch replies `Error input` to `p2mp` and `point-to-multipoint`. There is no virtual link. A range accepts `not-advertise` and no cost: `area <id> range <address> <mask>`.
- OSPF signs with MD5 or with a simple password: `ip ospf authentication md5` and `ip ospf authentication-key md5 <1-255> 0 <key>`:
    - The switch prints the key as clear text, and the read redacts it.
    - With `7`, the key must be a cipher. If not, the switch replies `The lenth of password is error.`
    - The command that removes a key with its ID (`no ip ospf authentication-key md5 7`) was not tested on a switch.
- A loopback accepts no `ip ospf` setting: the switch replies `Error input` to `ip ospf passive-interface` there. OSPF uses the loopback as a stub host because of its `network` line.
- The OSPF process prints its lines in a sequence that is not the input sequence, each with one space before it:
    - The test used a port that was not in service, a loopback, and two VLANs with no ports. They accepted the area types, ranges, timers, priority, NBMA links, and keys above. The switch printed them, and the plan was empty.
    - However, no person removed them one at a time. Thus Circuit sends them only with `--experimental`.
- OSPF in a VRF is `router ospf 1 vrf <name> router-id <id>`. It accepted the settings above, and the plan was empty:
    - On 2026-11-26, a plan removed it on tako-mmr-01 with `no router ospf 1`. The switch replied `Set successfully.` to this line. The plan then removed the VLAN interfaces and the loopback in its VRF. After one to two minutes, the switch restarted.
    - It is possible that the process stayed after the line. When the loopback was removed, the log showed `Process 1 (vpn-instance ctest), Interface loopback1 ... is Disabled`.
    - The log shows no cause. The next boot started with `The one of dual power2 supply is down`.
    - Circuit rejects OSPF in a VRF until the cause is known.

## IS-IS

- IS-IS is `router isis <n>`:
    - Its lines are `net`, `metric-style wide`, `set-overload-bit`, `is-type level-1|level-2-only`, `area-password md5 <key>`, and `domain-password md5 <key>`. The leak is `redistribute isis ip level-2 into level-1 route-map <name>`.
    - Each line prints with two spaces before it, and the leak prints with a space at its end.
    - The default is the two levels, `level-1-2`, which does not print. There is no multi-topology.
    - IS-IS can have more than one NET. The switch adds a new NET and keeps the previous one. Thus Circuit must remove the previous NET.
- IS-IS on an interface:
    - `ip router isis <n>` puts the interface in the process. If the process is not there, this line makes it.
    - The other lines are `isis network point-to-point`, `isis metric`, `isis passive`, `isis bfd enable`, and `isis password md5 <key>`. That key is for the two levels.
    - The keys of IS-IS print as clear text, and the read redacts them.
    - `isis bfd disable` removes `isis bfd enable` and does not print. `no isis bfd` is an `Incomplete command`, and the switch rejects `no isis bfd enable` at `enable`.
    - `no isis network` is also an `Incomplete command`. Thus the line that removes a link type is `no` and the full line. `no redistribute isis ip level-2 into level-1` removes the leak. For the other lines, use `no` and the keyword.
    - If you put an interface in a second process, the switch replies `The interface is already attached to the other process.` and rejects the line. When you remove an interface from a process, the switch removes the `isis` lines of the interface.

## BGP

- BGP is `router bgp <asn>`:
    - The block has `bgp router-id`, `bgp cluster-id`, `network <address> <mask>`, `aggregate-address <address> <mask> [summary-only]`, and the `neighbor <address>` lines of each session.
    - The first lines of a session are `remote-as`, `description`, `password`, `ebgp-multihop` (a maximum of 255), `update-source <address>`, and `timers <keepalive> <hold>` (0 to 21845, and 0 to 65535).
    - The other lines are `fall-over bfd`, `default-originate`, `route-reflector-client`, `send-community standard`, and `route-map <name> in|out`.
    - Each line prints as sent, but `fall-over bfd` prints with a space at its end. `send-community` without a type is an `Incomplete command`.
    - The password of a session prints as clear text, and the read redacts it.
- The sessions for IPv4 are directly in the block: `address-family ipv4` is an `Incomplete command`. The block always prints an `address-family` block for `ipv6`, `vpnv4`, `vpnv6`, and `l2vpn evpn`. The last three have `policy vpn-target`. The plan ignores these blocks.
- Without a route-map, a session accepts and announces all routes. Thus Circuit binds the route-map `circuit-reject-all` to a session without a policy.
- The switch sends communities only to a neighbor that has `send-community`.
- With `default-originate`, the switch sends a default route. The switch sends it also when it has no default route.
- `no neighbor <address>` removes a full session. `no neighbor <address> route-map in` removes its route-map. If you add the name, the caret marks it. To remove its other lines, use `no` and the keyword.
- If you send a new `remote-as` for a session that the switch has, it replies `The neighbor already exists in AS 64496`. This answer has no error word. Thus the plan removes the session and writes the full session again.
- A new `aggregate-address` for the same address and mask replaces the previous one.
- There is no `maximum-prefix`, `ttl-security`, `passive`, or `bgp confederation`. `bgp graceful-restart` without a timer is an `Incomplete command`: it accepts `restart-time` and `stalepath-time`. No line enables graceful restart, thus Circuit rejects it.
- A BGP session to an address with no route stays `Idle`:
    - The tests sent 192.0.2.0/24 to null with `ip route 192.0.2.0 255.255.255.0 null 0`. Thus no packet of a session went out of the switch. That route prints as `NULL 0` with a space at its end.
    - `show ip bgp summary` shows each session as Quagga does, with `never` and `Idle` for a session that did not come up. For a session that is up, Quagga shows the number of received prefixes in the position of the state. No session here showed that.
    - Without BGP, the switch replies `No BGP process is configured`.

## Route policies

- A route-map entry is `route-map <name> permit|deny <1-65535>`. The name has a maximum of 20 characters (`Invalid route-map name length, make sure no longer than 20.`):
    - Its lines print with one space before them, and there is no `!` between entries.
    - The match lines are `match ip address prefix-list`, `match community <list> [<list> ...]`, and `match as-path <number>`.
    - The set lines are `set local-preference`, `set metric`, `set ip next-hop`, `set as-path prepend <asn> ...`, `set comm-list <name> delete`, and `set community <values> [additive]` or `none`.
    - The other lines are `description` (a maximum of 80 characters) and `call`.
    - A new line of one type replaces the previous line of that type. To remove a line, use `no` and its type, such as `no match community`.
    - If an entry changes from `permit` to `deny`, the new entry replaces it, without its lines.
    - There is no `continue`, `on-match`, or large community. No route went through a route-map. Thus it is not known how the firmware uses one.
- `ip prefix-list <name> seq <n> permit|deny <prefix> [ge <n>] [le <n>]` prints at the top of the dump. The name has a maximum of 20 characters (`Invalid prefix-list name length, make sure no longer than 20.`):
    - `ge` and `le` must be longer than the prefix: `Invalid prefix range, make sure: len < ge-value <= le-value.` If `ge` is there, `le 32` does not print.
    - `0.0.0.0/0` without a range prints as `default`, and with `le 32` as `any`. With a different range, it also prints as `default`, and the switch does not keep the range. Thus Circuit writes a range of lengths for all routes on `0.0.0.0/1` and `128.0.0.0/1`.
    - The switch replies `Insertion failed - prefix-list entry exists.` to a second `0.0.0.0/0` entry in a list. This answer has no error word. An entry with the number of a different entry replaces it.
    - To remove an entry, use `no` and its full line, because `no ip prefix-list <name> seq <n>` is an `Incomplete command`. `no ip prefix-list <name>` removes a list.
- `ip community-list standard <name> permit <values>` prints each line with a space at its end. The name has a maximum of 32 characters (`List name length is over the max 32.`):
    - Values print as sent: `65535:65281` as numbers, and `no-export` by name. The switch rejects `0:0` with `Malformed community-list value.`
    - In the lists of Cisco, a line with more than one value matches a route that has all the values. Thus Circuit writes one value on each line.
    - To remove an entry, use `no` and its line. `no ip community-list standard <name>` removes a list.
    - `ip community-list expanded` is also available.
- `ip as-path access-list <number> permit <regex>` has a number, 1 to 500. The switch replies `Error input` to a name. The regex is the remaining part of the line. To remove an entry, use `no` and its line. To remove a list, use `no` and its number.
- On 2026-11-27, tako-mmr-01 accepted BGP, route policies, and IS-IS from the plans of Circuit, a change to each, and their removal:
    - The test used one process at a time, with five minutes between them. The uptime of the switch did not reset during the test. Each plan after that was empty.
    - No session and no adjacency came up, because the tests used VLANs with no port and neighbors with a route to null.

## DHCP and PPPoE

- DHCP server:
    - It is a pool, `ip dhcp server pool <name>`, with a maximum of 16 characters in the name. On the VLAN interface of the pool, it is `ip dhcp server`.
    - The pool contains `address <first> <last> mask <mask>`, `gateway`, `dns-server`, `dns-server <address> secondary`, and `lease expired <minutes>`, 30 to 10080.
    - A new `address` or `gateway` replaces the previous one. The switch rejects `no address`. `no gateway`, `no dns-server secondary`, and `no lease expired` accept no value.
    - A reservation is `ip dhcp static-bind <address> <mac> <pool>`, with the MAC as `0200.0000.0001`. `no ip dhcp static-bind <address> <mac>` removes it.
    - A pool with a reservation rejects all changes with `Please delete the static bind of the pool`. This answer has no error word. Thus the plan removes the reservations and binds them again after the change.
    - No client tried to get an address from a pool. Thus Circuit sends a DHCP server only with `--experimental`.
- A DHCP relay is `ip dhcp relay` and `ip dhcp relay target-ip <server>` on a VLAN interface, and each prints as sent:
    - The full switch has `ip dhcp relay` and `ip dhcp relay information option`, and `show ip dhcp relay` showed them as off.
    - On a switch in service, only the lines of the interface were applied. The lines of the full switch can get DHCP packets from all VLANs. Thus Circuit sends a relay only with `--experimental`.
- In the guide, ROS only adds PPPoE+ tags. It has no other PPPoE function.

## QoS

- A port sorts the packets that it receives into a local priority, 0 to 7, which is the queue. `show mls qos queue statistics interface <port>` shows queues 0 to 7:
    - In `show mls qos interface <port>`, a switched port trusts the PCP (`Trust mode : Cos`, `Priority : untagged 0`). A routed port trusts the DSCP (`Trust mode : Dscp`).
    - Each uses map 0, which is the map of the switch: PCP n to queue n, and DSCP n to queue n / 8.
    - A port that switches no VLAN is a routed port.
- On a port, `mls qos` accepts only `trust`, `priority`, `dscp-to-local-priority`, `flow-queue`, and `shaping`:
    - It trusts `dscp`, `cos`, or `port-priority`. The switch replies `Error input` to `dscp-or-cos`.
    - On a switched port, `mls qos trust dscp` and `port-priority` print as sent, and `no mls qos trust` removes them.
    - On a routed port, `mls qos trust dscp` is the default and does not print. The switch replies `This interface does not support this command.` to `port-priority`. This answer has no error word.
    - `mls qos priority 0` does not print.
- For the full switch, `mls qos` accepts `flow-queue`, `mapping`, `policer-profile`, and `wred` after it, and no `enable`:
    - `show mls qos interface` showed the trust and the map of a port without a line for the full switch. Thus Circuit sends no such line.
    - `mls qos` without a word after it was not tested, because it could change all the ports in service.
- `mls qos mapping dscp-to-local-priority <1-7>` makes a DSCP map, a copy of map 0, with `dscp <n> to local-priority <q>`:
    - It prints only the lines that are different from map 0, each with three spaces before it. There is no `!` between two maps.
    - To undo a line, set its DSCP to its queue in map 0.
    - `mls qos dscp-to-local-priority <n>` gives a port a map, and `no mls qos dscp-to-local-priority` removes it.
    - You cannot change a map that a port uses: `Map is being used.` This answer has no error word. Thus the plan first removes the map from each port. After the change, it binds the map again.
    - When no port uses a map, `no mls qos mapping dscp-to-local-priority <n>` removes it.
- `mls qos mapping cos-to-local-priority <1-7>` makes a PCP map with `cos <n> to local-priority <q>`. However, no line on a port accepts such a map: the switch rejects `mls qos trust cos 1` at the number. Circuit rejects `pcp` on all classes other than the default class.
- There is no queue scheduler. On a port and for the full switch, the switch replies `Error input` to `mls qos queue`:
    - A flow-queue profile is `mls qos flow-queue profile <1-4095>`, and on a port `mls qos flow-queue <n>`. It accepts only `queue <0-7> shaping cir <kbit/s> pir <kbit/s>` and `queue <n> wred`. No queue there is strict or weighted.
    - `mls qos shaping egress` on a port accepts `pir`.
    - The test did not show how the switch gets packets from its queues. Circuit rejects schedulers.
- Marking has these parts, and the switch only parsed them:
    - A `class-map <name> match-any` has `match dscp`, `match cos`, or `match access-list`.
    - A `policy-map` has a `class-map <name>` that accepts `set dscp`, `set cos`, `set local-priority`, and `police <policer>`.
    - A port has `service-policy ingress|egress <policy>`.
    - In a policy-map, the switch replies `This class-map does not match anything.` to `class-map <name>` if that class-map has no match. The CLI stays in the view of the policy-map. The next `exit` then closes configuration mode, and one more `exit` ends the session.
    - The policy of a port marks the packets that the port switches and also those that it routes. Thus Circuit rejects `qos.marking`.
- A policer is `mls qos policer-profile <name> single` with `cir <kbit/s> cbs <kB> pir <kbit/s> pbs <kB>`, `drop-color red|yellow`, and `set-pri green <0-7>`:
    - The switch replies `Error input` to `set-pri yellow` and `set-dscp`.
    - `rate-limit ingress|egress cir <kbit/s> cbs <kB>` on a port also accepts `pir <kbit/s> pbs <kB>`.
    - The two do not write a DSCP on the packets above the rate. Thus Circuit rejects two rates.
- On 2026-11-27, tako-mmr-01 accepted the two DSCP maps from the plans of Circuit:
    - The ports were not in service. They were a switched port in a test VLAN, a port that switches no VLAN, and a routed port. A change and the removal came after that.
    - Each plan after that was empty, but not for the ports in service, which the test did not touch.
    - No packet went through the ports. Thus classes and trust are experimental.
