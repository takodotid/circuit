# Junos traps

We saw these facts on a QFX5100-48S-6Q with Junos 21.4R3, unless an entry gives a different source. If an entry gives a version, the entry is about that version. If an entry has the text (no source), it comes from a comment in the code, and its source is not known.

## Candidate and commit

- Junos puts each change in a candidate, and applies the candidate at `commit`.
    - `commit confirmed N` applies the candidate. If no second `commit` comes in N minutes, Junos restores the previous config.
    - `commit` also saves the config. There is no other command to save it.
- `load set terminal` shows a rejected statement as `terminal:12:(8) syntax error: ...`. Then it shows `load complete`, and keeps each statement that it accepted. If Junos rejects a statement, Circuit discards the full candidate.
- Junos rejects `commit confirmed` in a private candidate, `configure private`: `error: commit confirmed not supported for private configuration`. The CLI guide of Juniper shows that `[edit private]` accepts it, from 11.4. Circuit applies from `configure exclusive` (21.4R3-S8.5).
- For some seconds after a commit, the switch can reset a new SSH login with `ECONNRESET` (QFX5100, 21.4R3).
    - It reset the proof login of Circuit after commits that deleted a DHCPv6 group, its pools, and a router advertisement interface. Some of these commits also deleted an IRB unit and its VLAN.
    - It also reset the first login of an apply, 5 seconds after a commit that added them.
    - The switch accepted a login 10 to 20 seconds after that.

## Statements

- Junos cuts a value at `(`, `&`, or `|`, unless the value is in quotation marks. For example, it stores `description a|b` as `a`, with an error. If a value contains a character other than a letter, a digit, or one of `_.:/@-`, the renderer puts quotation marks around it.
- The device selects the values that it shows in quotation marks. It shows `noc@example.com` with them, and `"Router"` without them. The plan compares the values without their quotation marks.
- The device shows only the longest version of a statement. When you set `... xe-0/0/0 edge`, the device does not show `set protocols rstp interface xe-0/0/0` again. Thus the renderer does not write the short statement.
- A delete cannot stop at a list that has entries with names. Junos rejects `delete interfaces xe-0/0/1 unit` with `syntax error, expecting <identifier>`, but it accepts `unit 0`. It rejects the same words after `show`. You can delete a full list of values, such as `vlan members` or `ciphers`.
- `delete` with a value removes the statement only if the value is the same. If the value is different, Junos shows `warning: statement not found` and changes no statement.
- `display set` shows `authentication-order` and `accounting events` with one value on each line, in their sequence.

## CLI, SSH, and console

- A `?` shows help, and Junos does not run it. But the Enter after it sends the line that you typed before it. That line can be a full command.
- The CLI runs each command on a line that comes through SSH: for `show system users | count; show version`, it runs the two commands. `circuit exec` rejects a `;` (QFX5100-48S-6Q, 21.4R3-S8.5).
- `| display json` writes each item as a list of objects, and the value is in `data`.
- Root logs in to a shell, `root@:RE:0%`, and enters the CLI with `cli`. All other users start in the CLI.
- The serial console has no flow control.
    - If you paste all the statements into `load set terminal` at the same time, the console gets too many characters. Some statements then have incorrect characters, and the load shows syntax errors.
    - The console does not always receive the `^D` that ends the load. Then it stays in the load.
    - On the console, Circuit sends each statement after the echo of the previous statement.
    - On a console, the line `{master:0}` comes before each prompt (no source).
- After a login, the console shows `Last login: ...`. This line ends in `login: `, the same as the login prompt. Only a `login: ` on a line without other text is the prompt.
- A switch with the factory config runs Auto Image Upgrade. This function writes on the console at intervals of some seconds, until you commit `delete chassis auto-image-upgrade`.
- `request pfe execute target fpc0 command "show sfp list"` runs through SSH without a shell, for a user of the class `super-user` (21.4R3-S8.5).
    - The answer comes after approximately 7 seconds, after the line `SENT: Ukern command: show sfp list`.
    - The answer gives an index to each SFP. The index starts at 1, and counts only the ports that have a module. Thus `sfp-0/0/9(9)` has index 9, and `sfp-0/0/46(46)` has index 10. The list does not contain the 40G ports.

## Users and login classes

- `operator`, `daemon`, `bind`, `kmem`, `nobody`, `sshd`, `tty`, and `uucp` are system accounts. If a user has one of those names, the commit check rejects it: `user name is used by a system account`.
- Junos shows a password that you set with `plain-text-password-value` as a `$6$` hash. It shows an SNMPv3 password as a `$9$` key, and a person can get the password from that key. Circuit redacts the two when it reads the config.
- A login class shows its `permissions` with one on each line. They are in the sequence from A to Z. The sequence in which you set them has no effect. After them come `allow-commands`, `deny-commands`, `allow-configuration`, and `deny-configuration`, in quotation marks. `show cli authorization` shows a user the permissions and the expressions of their class (21.4R3-S8.5).
- A user without the permission `secret` sees `/* SECRET-DATA */` for passwords, SSH keys, SNMPv3 keys, and OSPF keys. But this user sees the name of an SNMP community in clear text. `deny-configuration "(snmp community)|(snmp trap-group)"` prevents this: `show configuration snmp community` is then a `syntax error` (21.4R3-S8.5).
- If a class must not run a command, the switch answers `unknown command.` or `syntax error`. If a class must not set a statement, the switch answers `syntax error.`. The reference of Juniper does not agree with the switch (21.4R3-S8.5):
    - A class with only `view`, `trace`, and `view-configuration` can run `file list`. The switch also shows it `clear evpn`, `clear lacp`, `load dhcp-security-snoop`, `op url`, and `request system malware-scan`.
    - `test interface restart-auto-negotiation` needs only `view`.
    - The classes of Circuit deny those commands with `deny-commands`.
- If `allow-commands` and `deny-commands` match the same command, the longer match applies. `allow-commands "(^request system reboot)"` together with `deny-commands "(^request)"` lets a user run only `request system reboot` (21.4R3-S8.5).
    - If a class does not have the permission `rollback`, the answer to `rollback 1` is `error: Permission denied: only 'rollback 0' allowed`.
    - `[edit system login message]` needs `admin-control`. `allow-configuration "system login message"` gives only that part.
- The two classes that Circuit writes cannot read a log file (21.4R3-S8.5).
    - The answer to `show log messages` is `error: could not open 'messages'`. The answer to a path out of the log folder is `operation not permitted for user`.
    - The switch rejects SFTP: `subsystem request failed on channel 0`. The legacy SCP protocol connects, and the answer for `/config/juniper.conf.gz` is `Permission denied`.
    - Other users can read only public host keys, the logs of some daemons, and login records.
- `delete system tacplus-server` removes all the servers together.
    - `commit check` rejects `accounting destination tacplus` without a TACACS+ server.
    - With `authentication-order [ password tacplus ]`, a local user can log in when the switch cannot connect to its servers (21.4R3-S8.5).

## Ports and modules

- The module gives a 10G cage its name, not the config. `show chassis pic fpc-slot 0 pic-slot 0` shows the type of the module and counts the ports from 0. It does not show an empty cage (21.4R3-S8.5).
    - With `GIGE 1000T` or `GIGE 1000SX`, the name of the cage is `ge-0/0/N`. With `10GBASE LR` or `10GBASE ACU 3M`, the name is `xe-0/0/N`.
    - A port with `speed: "1g"` got a 10G module, and stayed down, because its `xe-` name was `disable`. `diff` and `apply` show a warning for this.
    - Juniper has a copper 10G module, JNP-SFPP-10GE-T. The [Gigabit Ethernet page](https://networkingdocs.hpe.com/documentation/us/en/software/junos/interfaces-ethernet-switches/topics/topic-map/switches-interface-gigabit.html) shows that its name is `ge-` and that it runs at 100M, 1G, or 10G. Thus Circuit shows no warning for a `10GBASE T` module.
- The MTU of a port includes the Ethernet header. `mtu 9018` is enough for packets of 9000 bytes with a VLAN tag. With it, an MTU of 9000 on a VLAN interface commits without a warning.
- Junos commits a VLAN interface that has a larger MTU than its ports. It shows only a warning: `mtu 9000 is bigger than member link`.
- Junos has no `protocols stp`. For STP, use RSTP with the limit `force-version stp`.
- You can delete the factory VLAN `default`.
- The native VLAN must also be in `vlan members`. If it is not, the switch drops the frames without a tag (no source).
- `chassis aggregated-devices ethernet device-count N` makes the LAG interfaces `ae0` to `ae<N-1>` (no source).
- A VRRP group preempts, unless it has `no-preempt` (no source).
- Junos stores `set switch-options interface xe-0/0/1 interface-mac-limit 1 packet-action drop` on the unit of the port, in two statements. They are `... interface xe-0/0/1.0 interface-mac-limit 1` and `... interface-mac-limit packet-action drop`. The renderer writes those two.
- LLDP sends the SNMP index of a port as its port ID, `PortIdSubtype: local`, `PortId: 520`. From this, a neighbor cannot identify the port. With `set protocols lldp port-id-subtype interface-name`, LLDP sends `et-0/0/52`. The renderer sets this on each switch that runs LLDP.
- `show lldp neighbors` has no column for the port of the neighbor. Its `Port info` is the description of that port.
    - `show lldp neighbors detail | display xml` gives the port in `lldp-remote-port-id`. Circuit reads that field.
    - In the same output, `lldp-local-port-id` is a number, `520`. The name of the local port is in `lldp-local-interface`.
- `commit check` accepts a routed unit with two tags: `flexible-vlan-tagging`, `encapsulation flexible-ethernet-services`, and `unit <n> vlan-tags outer <o> inner <i>` with `family inet address` (21.4R3-S8.5, in a candidate). But Circuit rejects `inner_vlan_id`, because the Q-in-Q page of Juniper shows these limits:
    - QFX5000 switches do not have two tags with `family inet`.
    - Only switches without ELS have IRB interfaces on Q-in-Q VLANs.
- Proxy ARP on an IRB unit is `proxy-arp restricted` or `unrestricted`. `commit check` accepts the two (21.4R3-S8.5, in a candidate).
    - The proxy ARP page of Juniper shows that `restricted` does not answer a request that has its source and its target in one subnet. It shows that `unrestricted` answers each request for which it has a route, also through the same interface.
    - `commit check` rejects a static ARP entry with `publish` on an IRB, `family inet address <a> arp <ip> mac <mac> publish`. The error is `Static arp on an irb interface needs to specify l2-interface`.
    - With `l2-interface xe-0/0/40.0`, `commit check` accepts the entry. The switch shows it as three lines: `l2-interface`, `mac`, and `publish`. The documentation of Juniper does not give the MAC address in the answer of such an entry.

## QinQ and VLAN translation

- A VLAN with a `vlan-id` does not accept a unit with `vlan-id-list` or `input-vlan-map` (21.4R3-S8.5). The error is `interface with vlan-id-list/inner-list cannot be added to a vlan with a vlan-id/vlan-tags configured`.
    - A trunk on unit 0 cannot join a VLAN without a `vlan-id`. Thus a QinQ VLAN has no ID.
    - Each trunk joins the QinQ VLAN with `unit <id> encapsulation vlan-bridge` and `vlan-id <id>`. The trunk also keeps its unit 0, and has `encapsulation flexible-ethernet-services`.
- For `vlan-rewrite translate <from> <to>` on unit 0 of a trunk, the `vlan members` must contain the VLAN with the ID `to`. If they do not, `commit check` rejects it.
    - `commit check` also rejects it if `from` is the ID of a member VLAN, or if two translations have the same `to`: `Ambiguous to-vlan-id statement present`.
    - Together with `native-vlan-id`, `commit check` accepts it, with `native-vlan configured shouldn't have VLAN translation configured under trunk`.
    - A second `translate` of one `from` replaces the first (QFX5100, 21.4R3-S8.5, in a candidate).
    - We did not test this with traffic. A [2018 juniper-nsp report](https://puck.nether.net/pipermail/juniper-nsp/2018-May/035614.html) shows that a QFX5100 on 17.4 did not translate with it in `ethernet-switching`. Thus it stays experimental in Circuit.

## Filters and port protection

- Two families cannot have a firewall filter with the same name. Thus the services filter is `circuit-services` for IPv4 and `circuit-services-v6` for IPv6.
- Junos keeps the sequence of the terms in a policy or a filter, and `set` adds a new term at the end. Thus, to change a policy or a filter, Circuit writes all of it again.
- A port filter cannot match the VLAN in which the port switches a frame: `learn-vlan-id not supported on ingress interface`.
- An `ethernet-switching` filter accepts `from ether-type ipv4`, `ipv6`, and `arp` by name. A port has only one `filter input`. Ethertypes use it, and an `ingress_acl` also uses it. Circuit does not merge them: it rejects the two on one port.
- An `ethernet-switching` filter matches an IPv4 source as `from ip-source-address`.
    - It matches an IPv6 source only in `from ip-version ipv6 ip6-source-address`. `from ip6-source-address` is a syntax error.
    - The switch shows a MAC address with its length, `02:00:00:00:00:01/48`.
    - A port that is bound to its hosts gets one filter with these statements, `circuit-bound-xe-0-0-1`.
- An `ethernet-switching` filter cannot match the data in an ARP packet. It matches only the `arp-type`, which is a request or a reply. A bound port accepts ARP from the MAC addresses of its hosts. But the port cannot stop one of those hosts if the host uses the address of a neighbor in ARP.
- A bound port immediately drops the traffic that does not match. With an incorrect address in the binding, the host gets no answer to its pings. With an incorrect MAC address in the binding, the port also drops the ARP of the host. The gateway then answers `Destination host unreachable`.
- The switch accepted each protocol number from 0 to 255 in the filter fields below. It showed each number as we wrote it, `protocol 4`, not as a name. `commit check` accepted all of them (21.4R3-S8.5, in a candidate).
    - The `protocol` and `next-header` of a filter
    - The `ip-protocol` and `next-header` of an `ethernet-switching` filter.
- Junos commits a filter on a port that has no optic. But `show pfe filter hw filter-name <filter>` shows `No hardware instance present` until the port is there. On a port that is in use, it shows `Programmed: YES`.
- `rpf-check mode loose` in `family inet` or `inet6` commits without a warning. But the Feature Explorer of Juniper shows the loose mode only for the QFX5120 and the models after it.
    - One report shows that a QFX5100 on Junos 16.1 uses the same check in the loose mode as in the strict mode ([juniper-nsp, March 2017](https://puck.nether.net/pipermail/juniper-nsp/2017-March/033968.html)). Circuit rejects the loose mode.
    - With `rpf-check`, `show interfaces irb.<unit> extensive` shows `uRPF` in the flags of the family, and counts `RPF Failures`.
- For RA guard, write only `router-advertisement-guard vlans <name>`. `stateless` or `stateful` after it is a syntax error. A port is `interface <unit> mark-interface block` or `trusted`. In DHCP snooping, `group <name> overrides trusted` or `untrusted` commits without a warning (21.4R3-S8.5).
- `protocols layer2-control bpdu-block interface <port>` applies to one interface. `bpdu-block-on-edge` applies to all edge ports (no source).
- By default, DHCP snooping trusts a trunk, and does not trust an access port. ARP inspection trusts the same ports as DHCP snooping (no source).
- A storm-control profile has one threshold for all types of traffic (no source).
- Junos limits the traffic to the CPU for each protocol group, in packets each second: `system ddos-protection protocols`. The source is the guide of Juniper.
- `then dscp` in a filter is for `family inet` (21.4R3-S8.5, in a candidate).
    - `family inet6` accepts `then traffic-class`, and `then dscp` there is a syntax error.
    - `commit check` accepted `then forwarding-class` together with `then dscp` and `then accept` in the input filter of an IRB unit.
    - The device sets the sequence in which it shows the actions of a term: `loss-priority`, `forwarding-class`, `accept`, and then `dscp`.

## Policers and class of service

- Junos shows the `bandwidth-limit` and `burst-size-limit` of a policer with `k`, `m`, or `g` only if the result is an integer below 1000. The same is true for the `shaping-rate` of a port (QFX5100, 21.4R3, in a candidate).
    - It shows `250000` as `250k`, `2000000` as `2m`, and `1500m` as `1500000000`. It does not change `1250000`.
    - The `shaping-rate` of a port does not accept a `burst-size`: `syntax error`.
    - `commit check` accepted a two-color policer in a filter of the switching family.
- `show class-of-service` marks the statements that a QFX5100 ignores: `## Warning: statement ignored: unsupported platform (qfx5100-48s-6q)`. `display set` and `commit check` do not show this (21.4R3-S8.5, in a candidate).
    - It marks the `shaping-rate` of a port, also when the port has a scheduler map.
    - It marks the `buffer-size exact` and `temporal` of a scheduler.
    - It marks the `fill-level 20 drop-probability 0` of a drop profile without `interpolate`.
    - `show firewall` marks `prefix-action` with `configuration block ignored`.
    - An `interpolate` drop profile accepts a maximum of 2 fill levels: `Max 2 fill levels and probabilities are allowed`.
- Junos shows the code points of a classifier as you write them, with one on each line: `000000` as `000000`, and `ef` as `ef` (21.4R3-S8.5, in a candidate).
    - `delete class-of-service classifiers dscp` and `... forwarding-class <class> loss-priority` are `syntax error, expecting <identifier>`. `... forwarding-class <class>` deletes the class.
    - On a switched port, a classifier is on `unit 0`. On a routed port, it is on the port, not on a unit. A scheduler map is on the port.
    - If a port has the two types of classifier, the DSCP classifier applies to IP packets. An IRB unit accepts no classifier. The source is the documentation of Juniper.
    - `commit check` accepted a scheduler map with two `strict-high` queues. It accepted a forwarding class with the name `best-effort` on queue 2, and eight classes on queues 0 to 7.
- `commit check` accepted a second pair of classifiers with the name `circuit-untrusted` together with `circuit` (21.4R3-S8.5, in a candidate).
    - Each classifier of the second pair puts all its code points in one forwarding class.
    - Unit 0 of a switched port, a routed port, and a LAG each accepted one of the two pairs.
    - After a change from one pair to the other, and after the removal, the plan was empty.
- A QFX5100 has 8 unicast queues, 0 to 7. It puts broadcast, multicast, and flooded packets in different queues. The source is the documentation of Juniper.
- On a LAG, a QFX shapes each member to the rate. A VLAN interface has no shaper. The source is the port shaping page of Juniper.

## Routing policy

- An export policy applies to each active route, not only the routes of BGP. Before the export policy of a session, the renderer puts `circuit-bgp-origin`. This policy accepts these routes, and rejects all other routes:
    - The routes of BGP
    - The prefixes in `routing.bgp.originated_prefixes`
    - The aggregates.
- An aggregate counts each active route that has a longer prefix in its range. This includes the routes with the protocol Direct. `circuit-aggregate-contributors` keeps the routes of BGP and the originated prefixes. Junos has no summary-only setting. If an aggregate has `summary_only`, `circuit-bgp-origin` rejects the routes in it.
- One policy term cannot filter IPv4 and IPv6 prefixes together: `invalid prefix ::/0 for family inet`. Thus a rule for the two families becomes one term for each family. The prefixes in the policies of Circuit also become two lists, such as `networks` and `networks-v6`.
- `as-path-neighbors`, `as-path-origins`, and `as-path-transits` start with Junos 21.3 (no source).
- If one term has two `as-path` names, it matches a route when one of the two matches.
    - `as-path-neighbors`, `as-path-origins`, and `as-path-transits` each have an `as-list`. Junos joins them to `as-path` with AND. `as-path-transits` also matches the first AS and the last AS.
    - An `as-list` rejects AS 0, `RPD Policy: Invalid AS 0`, and AS 4294967295, `Restricted AS value (4294967295) not permitted`. An AS path regular expression accepts the two.
    - An AS path regular expression also accepts alternatives with ranges, `(23456|64496-64511)`. But the commit check rejects a set with more than one item, `[23456 64496-64511]`: `invalid character class`.
    - For these facts, we used `test policy` with static routes that had `as-path path` and `community`.

## BGP

- Junos commits BGP without a license, with only a warning, `requires 'bgp' license`, and its sessions become established. The same is true for the other features that have a license.
- Without BGP in the config, `show bgp neighbor` and `show bgp summary` show `BGP is not running`. With `| display json`, that text is the `data` of an `output` item. The JSON does not contain the `Warning: License key missing; requires 'bgp' license` of the text output (21.4R3-S8.5).
- The documentation of Juniper gives these facts about the BGP state. We did not have a switch with a BGP session to test this code.
    - `show bgp neighbor` does not give the time in the state. Only `show bgp summary` has it, as `elapsed-time`, but the summary does not give the routing instance.
    - While the session is up, `peer-address` has the TCP port after it, such as `192.0.2.1+179`.
    - A session that is closed at its prefix limit has the flag `PrefixLimitIdle`.
- Without `teardown`, `prefix-limit` only writes a log message. `idle-timeout` is in full minutes, with a maximum of 2400 (no source).
- Junos accepts and announces each route through eBGP, unless a policy changes this: `Default eBGP mode: advertise - accept, receive - accept`. Circuit gives `circuit-reject-all` to a session without a policy.
- `routing-options confederation` is only for the full router. In a routing instance, it is `syntax error: confederation`.
    - Junos shows it as `confederation <identifier>`, and one line `confederation members <AS>` for each member. The Junos documentation includes each member AS, and also the member AS of the router. The renderer does the same.
    - `show bgp neighbor` shows a neighbor in a different member AS with the option `Confed` and `Local: AS <member AS>`. It shows an external neighbor with `Local: AS <identifier>`.
- Junos has no setting that sends a default route to one neighbor.
    - For each family of the session, Circuit adds `aggregate route 0.0.0.0/0 passive preference 4294967295`, or the same for `::/0`. This route is always there, but the switch prefers all other default routes. Thus the forwarding does not change.
    - `circuit-default-route` announces the active default route. In the export of the session, it comes before `circuit-bgp-origin`.
    - The switch announced a static default route through the neighbor with the address of that neighbor as the next hop. Thus the term sets `next-hop self`.
- For IPv4 routes through an IPv6 session, the family needs a local IPv4 address: `Local IPv4 address must be configured`.
- Graceful restart is enabled only with `routing-options graceful-restart`, for all BGP groups together. `show bgp neighbor` then shows `GracefulRestart` in its options.
    - Without that statement, `graceful-restart` on a group, or in `protocols bgp`, does not enable it.
    - Without all of them, BGP continues to help a neighbor that restarts. `graceful-restart disable` on a group adds `GracefulRestartHelperDisabled`.
    - Thus Circuit rejects graceful restart on only some neighbors.
- A BGP group in a `virtual-router` routing instance uses the AS of the `master` instance (21.4R3-S8.5).
    - Its router ID is the address of one of the interfaces of the instance, unless the instance sets `routing-options router-id`.
    - `routing-options graceful-restart` in the instance enables graceful restart for the groups of the instance.
- `commit check` accepts `ttl 255` on a single-hop eBGP group. With `multihop`, it shows the error `This option is valid only for single-hop EBGP neighbor` (21.4R3-S8.5, in a candidate).
    - A filter on `lo0` accepts `ttl-except 255` and `hop-limit-except 255`. The Juniper table of QFX match conditions does not contain them. In one term, `ttl` and `ttl-except` replace each other.
    - Juniper tells you to accept BGP from a single-hop neighbor only with TTL 255. But a script in the community of Juniper drops the values below 254 on `lo0`. We did not test if the loopback filter of a QFX5100 gets 255 or 254.
- The BGP roles of RFC 9234 are `otc-local-role` on a group or a neighbor. The route leak page of Juniper gives them to MX routers and Junos OS Evolved from 25.2R1. On 21.4R3-S8.5, `set protocols bgp group <g> neighbor <n> otc-local-role provider` is a `syntax error`.

## BFD

- A BGP group, an OSPF interface, and a static route accept `bfd-liveness-detection minimum-interval N` and `multiplier N`. Junos shows the two as we sent them, also the default `multiplier 3`. A multihop group accepts them without a `local-address`.
- `bfd-liveness-detection` has no default interval. The default multiplier is 3 (no source).
- BFD on a BGP session starts only when the session is up. `show bfd session` shows no session for a neighbor in `Connect`, although the neighbor shows `<BfdEnabled>`.
- Junos withdraws a static route with BFD while its next hop does not answer BFD. Thus `show route` does not show the route. A session that is down sends at intervals of 2 seconds, `Transmit Interval 2.000`. The interval in the config does not change this.
- `bfd-liveness-detection` on a static route also monitors a `qualified-next-hop`: a session to that address starts.

## OSPF

- An OSPF MD5 key has a maximum of 16 characters. `commit check` rejects a longer key with `ospf authentication-key "<the key>"(24) longer than 16 characters`, and shows the key in clear text. The switch shows the key in the config as `$9$...`.
- Junos shows `stub` or `nssa` only through the settings in it, such as `nssa default-lsa default-metric 15`.
- The border router of an NSSA announces its default route only with `default-lsa` (no source).
- An OSPF `area-range` accepts `override-metric` from 1. Junos rejects `override-metric 0` with `Value 0 is not within range (1..16777215)` (21.4R3-S8.5, in a candidate).
    - A delete must contain the range, `delete ... area-range 192.0.2.0/26`. Without the range, `delete ... area-range` is `syntax error, expecting <identifier>`.
    - `delete ... area-range 192.0.2.0/26 restrict` removes only `restrict`.
- The name of an OSPF `virtual-link` has two parts, `neighbor-id 192.0.2.2 transit-area 0.0.0.1`. A delete must contain the two parts (21.4R3-S8.5, in a candidate).
    - `delete ... virtual-link` and `delete ... virtual-link neighbor-id 192.0.2.2` are `syntax error, expecting <flag-value> or <attribute-value>`.
    - `ospf3` also accepts virtual links and an IPv6 `area-range`, and also in a `virtual-router` instance.
- `commit check` accepts OSPF `interface-type nbma` and `p2mp` on an IRB unit (21.4R3-S8.5, in a candidate).
    - An NBMA neighbor is `neighbor 198.51.100.2 eligible`. `delete ... neighbor 198.51.100.2 eligible` removes only `eligible`. The reference of Juniper shows that a neighbor without `eligible` cannot become the DR.
    - On `p2mp`, `dynamic-neighbors` learns the neighbors. Without it, the example of Juniper contains each neighbor, because there is no discovery.

## IS-IS

- IS-IS commits and runs on a QFX5100 without its license, with `warning: requires 'isis' license`. The switch uses the `family iso address` of `lo0.0` as its NET. `show isis interface` shows `lo0.0` as passive, with `passive` and without it (21.4R3-S8.5).
- With `protocols isis topologies ipv6-unicast`, an interface has two metrics: `metric`, and `level <n> ipv6-unicast-metric` for IPv6. Thus Circuit writes the two from the one metric of the project. `commit check` accepts `topologies ipv6-unicast` together with `no-ipv6-routing`, and shows no message. Thus `circuit validate` rejects `multi_topology` without IPv6 (QFX5100, 21.4R3-S8.5, in a candidate).
- To leak level 2 routes into level 1, Juniper uses an IS-IS export policy. The policy has `from protocol isis`, `from level 2`, `to protocol isis`, and `to level 1`. `commit check` also accepts such a policy when it runs a different policy as a subroutine, `from policy <name>` (QFX5100, 21.4R3-S8.5, in a candidate).
- To delete the levels of an IS-IS interface, give the number of each level: `delete protocols isis interface <name> level 1`. Without the number, `delete protocols isis interface <name> level` is a syntax error (QFX5100, 21.4R3).
- An IS-IS level gets HMAC-SHA-1 from a key chain, `level <n> authentication-key-chain <chain>` (QFX5100, 21.4R3-S8.5, in a candidate).
    - To send the packets of RFC 5310, a key needs `options isis-enhanced`. Without this option, a key signs as in RFC 5304. The source is the documentation of Juniper.
    - At `set`, Junos rejects a key chain name that ends in a number: `Keychain name must not end with number.`
    - The ID of a key is 0 to 63: `Value 64 is not within range (0..63)`. `algorithm hmac-sha2-256` is a syntax error. The documentation of Juniper gives HMAC-SHA2 for key chains from 24.2R1.
    - Junos shows the `start-time` of a key in the time zone of the switch, `"2001-1-1.00:00:00 +0700"`. It shows the `secret` as a `$9$` cipher.
    - A key signs from its `start-time`. Circuit writes 2001-1-1, which is before the time on each switch. Thus the key signs immediately (no source).
    - `commit check` accepted a key chain on level 2 together with an MD5 key on level 1.
- The key of an IS-IS level signs the hellos, the link-state packets, and the sequence number packets (no source).

## Static routes and routing instances

- A static route that has a next hop and an interface is `qualified-next-hop <address> interface <unit>` (21.4R3-S8.5, in a candidate).
    - The switch shows a preference for it on a different line, before the interface.
    - A link-local IPv6 next hop must use this statement. `commit check` rejects `next-hop fe80::2` without it: `RT: link-local next-hop must be configured with an interface using qualified-next-hop`.
- `routing-options instance-import` gets routes from other routing instances through a policy. The terms of the policy match `from instance <name>`, and `master` is the main instance. `from policy <name>` runs a different policy as a subroutine there. A QFX5100 commits the two without a license warning (21.4R3-S8.5).
- `routing-instances <name> instance-type forwarding` is `syntax error, expecting <data>`. `commit check` accepts filter-based forwarding into a `virtual-router` instance without interfaces (21.4R3-S8.5, in a candidate).
    - `display set` shows the description of a routing instance after its routes. It shows `import-rib` with one table on each line, in sequence.
    - The instance had static routes. One had `next-table inet.0`, and one went through an IRB unit of the main routing table.
    - The config had `interface-routes rib-group inet` and `inet6`. In `rib-groups <group> import-rib`, `inet.0` came first, and then `<name>.inet.0`.
    - Each family had a filter with `then routing-instance <name>` on IRB units.
- `system services ssh` does not accept `routing-instance`: it is a syntax error. `commit check` rejects `system name-server <address> routing-instance <instance>` with `Only routing-instance supported is mgmt_junos`. It accepts these in a routing instance (21.4R3-S8.5):
    - A syslog host, an NTP server, a RADIUS or TACACS+ server, and a trap group
    - A DHCP local server and its address pool, in `routing-instances <instance>`.
- `commit check` accepts `system services rest routing-instance <instance>` with a `virtual-router` instance. The reference of Juniper shows that users then connect to the REST API through that instance. It also shows that the other management services do not accept a routing instance (21.4R3-S8.5, in a candidate).

## MPLS and EVPN

- `commit check` accepts MPLS and LDP on a QFX5100 without their licenses, on the unit of a port and on an IRB unit. The warnings are `warning: requires 'mpls' license` and `warning: requires 'ldp' license`. We did not commit the config. Thus we do not know if LDP runs without the licenses (21.4R3-S8.5).
- Junos has no LSR ID for LDP in the main instance. LDP uses the router ID (no source).
- `commit check` accepts EVPN-VXLAN in the default switch without its licenses (21.4R3-S8.5, in a candidate).
    - `protocols evpn encapsulation vxlan` shows `warning: requires 'evpn-vxlan' license`. The `vxlan` of a VLAN shows `warning: requires 'vxlan' license`.
    - We did not commit the config. Thus we do not know if EVPN-VXLAN runs without the licenses.
    - `from family evpn` matches EVPN routes in a policy term.
- `switch-options vtep-source-interface` accepts only a loopback unit. Junos rejects `irb.3511` with `Prefix must be lo` (21.4R3-S8.5, in a candidate).
    - The `vxlan` of a VLAN does not accept a `udp-port`.
    - `switch-options vrf-target` accepts an `import` target and a different `export` target. Without either target, `commit check` rejects the config: `vrf-import or vrf-target must be configured for evpn instance default-switch`.
    - `protocols evpn vni-options vni <vni> vrf-target import` is a syntax error.
    - `commit check` accepts an IRB on the VLAN of a VXLAN segment. But the documentation of Juniper shows a QFX5100 as a VTEP that does not route VXLAN.
- If the AS in a route distinguisher or a route target is above 65535, Junos shows it with `L` (21.4R3-S8.5, in a candidate). It shows `route-distinguisher 4200000000:351` as `4200000000L:351`, and `target:4200000000:10351` as `target:4200000000L:10351`.

## DHCP and router advertisements

- One interface cannot have a DHCP server and a DHCP relay: `Interface irb.10 already configured`.
- `commit check` rejects two `dhcp-local-server` groups on one interface with `Interface irb.3541 already configured.` (21.4R3-S8.5, in a candidate).
    - It accepts one group on the interface that has two pools. One pool is for the network of the interface, and one is for the network of the clients of a relay.
    - The server of Juniper uses the pool with the network that contains the `giaddr` of the request from the relay.
- An address-assignment pool holds one family. If you set `family inet` on a pool with `family inet6`, it replaces `family inet6` (21.4R3).
    - An inet6 `range` accepts `low` and `high` with their length, `2001:db8::1000/128`. Without the length, the answer is `missing required prefix length`.
    - `dhcp-local-server dhcpv6` commits on a QFX5100, with `delegated-pool` and `process-inform pool` in the `overrides` of a group.
    - `display set` shows the `maximum-lease-time` of a pool before its DNS servers.
- `relay-option-82` needs `circuit-id` or `remote-id`. If it has only `circuit-id`, the value is the port and its VLAN. The source is the reference of Juniper.
- `display set` shows the prefix of a router advertisement on a line without options only if the prefix has no option, such as `no-autonomous`. It shows the DNS servers before the prefixes. If the VLAN of an IRB unit has no port that is up, `show ipv6 router-advertisement interface` shows `Router advertisement not running` (21.4R3-S8.5).
- If the config has no `min-advertisement-interval`, Junos uses a third of the maximum, as in RFC 4861 (no source).

## SNMP

- Junos shows an SNMP community in clear text. The value of the community is also its name. Thus a new value is a second community.
    - During the apply, Circuit finds the previous communities, and does not show them. It deletes them by name, and then sends the new community.
    - The name of a version 2c trap group is the community in its traps. Circuit does the same for it. Such a group has one port (no source).
- The port of a version 3 trap receiver is `snmp v3 target-address <name> port`. `address-port` is a syntax error. The receiver is a target address that sends as its user (no source).
- `commit check` accepts `snmp routing-instance-access` and `snmp community <c> routing-instance <instance> clients <prefix>` (21.4R3-S8.5, in a candidate). But Circuit rejects `monitoring.snmp.vrf`, because the SNMP pages of Juniper for routing instances show this behavior:
    - A request that comes in a routing instance contains the community `<instance>@<community>`.
    - The requests and the answers continue to go through the main instance.

## Syslog and certificates

- Junos has no debug level for syslog. Circuit writes `any`, which accepts all messages (no source).
- `commit check` accepts `system syslog host <host> transport tls` when the switch has no CA certificate (21.4R3-S8.5, in a candidate).
    - The statements are `system syslog host <h> transport tls`, `tlsdetails trusted-ca-group <g> ca-profiles <p>`, and `security pki ca-profile <p> ca-identity <p>`.
    - The command `request security pki ca-certificate load ca-profile <p> filename <file>` installs a CA certificate. It loads a file that you copied to the switch before. Thus no statement contains the certificate.
    - The 21.2R1 release notes of Juniper show syslog through TLS for the QFX Series. But the Feature Explorer of Juniper does not show it for a QFX5100.
- The revocation list of a CA is `security pki ca-profile <p> revocation-check crl url http://...`. `commit check` accepts it without the certificate of the CA (21.4R3-S8.5, in a candidate).
    - `request security pki ca-certificate load` loads that certificate, the same as for syslog through TLS.
    - The reference of Juniper for `revocation-check` contains only services routers and their service cards. The Feature Explorer of Juniper shows no revocation lists for a QFX.

## Flow export and probes

- Junos shows an sFlow interface with its unit, `xe-0/0/0.0`.
- `commit check` accepts IPFIX (21.4R3-S8.5, in a candidate). But for a QFX5100, the Feature Explorer of Juniper does not contain inline flow monitoring or IPFIX, only sFlow. Circuit obeys the Feature Explorer here, as it does for the loose mode of uRPF. Thus Circuit exports sFlow, which has no flows with a timeout. `commit check` accepted these statements:
    - A `services flow-monitoring version-ipfix template` with `flow-active-timeout` and `flow-inactive-timeout`
    - A `forwarding-options sampling instance` that has the template in its `flow-server`, and `inline-jflow` as its output
    - `chassis fpc 0 sampling-instance`, and `sampling input` on a routed port.
- An RPM test to an IPv6 target is `probe-type icmp6-ping` with `target inet6-address`. Its source is `inet6-options source-address`. We used only `commit check` for these facts (21.4R3-S8.5).
    - Junos rejects `target address 2001:db8::1` with `invalid ip address or hostname`.
    - `commit check` rejects a test without a target: `Target address is mandatory test parameter`.
    - The name of a test has 1 to 32 characters.
    - Junos identifies a test with an owner and a name, as in RFC 4560 (no source).
