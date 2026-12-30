# Arista EOS traps

Seen on a DCS-7060CX-32S running EOS 4.29.7M, through its serial console at 9600 baud.

- A configuration session (`configure session <name>`) takes lines without applying them. `rollback clean-config` resets it to the factory default, `show session-config diffs` shows what a commit would change, and `abort` drops it. `commit timer hh:mm:ss` commits at once and rolls back when the time runs out, logging `%SYS-3-CONFIG_SESSION_COMMIT_TIMER_TIMEDOUT`, unless `configure session <name> commit` confirms it first, from any login. So `commit timer` is not a way to try syntax: try it in a session and `abort`.
- A session keeps taking lines after one is refused, and a commit then applies the rest. The apply checks every answer for `% ` and aborts the session on the first one. A line starting with `! ` is a warning, such as `! Transceiver for interface Et5/1 is not present`.
- A `?` anywhere in a line opens the CLI's help at once, and the line goes on without it: a password with a `?` is set to another value without an error. A user's password is sent as its SHA-512 crypt hash, and any other secret holding a `?` or a line break stops the apply before anything is sent.
- The factory default has a user `admin` with no password, which logs in on the console with no password prompt. It is not printed, not even after `rollback clean-config`, and comes back with a session that lists no `admin`. `no username admin` removes it and prints as `no username admin`, so the render writes it when the config has no user `admin`.
- A login starts at the unprivileged prompt, `>`, whatever the user's privilege, unless `aaa authorization exec` is set. `enable` without an enable password moves any user to privilege 15. With `enable password sha512 <hash>`, `enable` asks `Password:`, which Circuit answers with `management.privilege_password`. So Circuit can't log in to remove an enable password the config no longer holds: remove it by hand.
- Roles are enforced only with `aaa authorization commands all default local`, and never on the console unless `aaa authorization serial-console` is set. Even then the built-in `network-operator` runs every EXEC command, `reload` and `clear` among them, and `show running-config` shows the hashes and the SNMP community. A user `noc` with that role ran `enable` and `configure` on the console. So Circuit's `operator` and `read-only` are roles of its own, `circuit-operator` and `circuit-read-only`.
- The console is 80 columns wide and wraps a long line's echo with a space in it. `terminal width 32767` turns wrapping off.
- The SSH server offers `publickey` and `keyboard-interactive`, not `password`, with the default `management ssh`. It asks one hidden question for the password, which Circuit answers.
- `show running-config` prints a password as `secret sha512 <hash>` with a salt of its own, so the same password prints differently after each apply, and an SNMP community in clear.
- EOS doesn't print a setting at its default: `logging trap informational`, `vlan 1` while its name is `default`, `switchport access vlan 1`, a native VLAN of 1, and `privilege 1`. The render leaves each out.
- A forced speed prints in its long form: `speed 40g` prints as `speed forced 40gfull`, `10g` as `10000full`, and `1g` as `1000full`. The render writes the long form.
- A standard ACL prints a sequence number on each entry, from 10 in steps of 10, and one address as `host <address>`.
- An SNMP community takes one family's ACL: `snmp-server community X ro ipv6 <acl>` replaces `snmp-server community X ro <acl>`, and both in one line is `% Invalid input`.
- An address that overlaps another interface's subnet is refused as the line is typed: `% Subnet 192.0.2.0 overlaps with existing subnet ...`.
- A QSFP100 port not broken out is named by its first lane, `Ethernet1/1`. The two SFP+ ports are `Ethernet33` and `Ethernet34`, and the management port is `Management1`.
- A switch with no startup-config starts in Zero Touch Provisioning and retries forever. `zerotouch cancel` stops it and reloads. Once a startup-config is saved, it doesn't start again.
- A LAG is `interface Port-Channel N`, and a member joins with `channel-group N mode active` for LACP or `mode on` for a static LAG. The member keeps its description and speed; the LAG carries the rest.
- A storm-control percent keeps two decimals: `level 0.125` prints as `level 0.13`. A level of 100 holds nothing back and doesn't print.
- Port security's own mode is shutdown: a MAC address past the limit takes the port down. `switchport port-security violation protect` drops its frames instead, with an ACL, and prints in place of `switchport port-security`. A maximum of 1 doesn't print.
- A port is an edge port when it sees no BPDU (`spanning-tree portfast auto`, which doesn't print). `no spanning-tree portfast auto` makes it a plain port, and `spanning-tree portfast network` prints that line too. A port priority of 128 doesn't print.
- LLDP runs on every port from the factory default. `no lldp run` turns it off on the whole switch, and a port turns it off on itself with `no lldp transmit` and `no lldp receive`. So the render writes `no lldp run` only when LLDP runs on no port.
- EOS sends router advertisements on every link with an IPv6 address until told `ipv6 nd ra disabled`. Its own interval is 200 seconds and lifetime 1800, which don't print, and an interval prints in milliseconds: `ipv6 nd ra interval 30` is `ipv6 nd ra interval msec 30000`.
- A VRRP group preempts unless told `no vrrp N preempt`, and prints `no vrrp N peer authentication`. The render leaves out priority 100 and an advertisement every second, RFC 5798's own.
- An interface prints its `vrf` before its addresses.
- Option 82 on a DHCP relay is `ip dhcp relay information option`, one setting for every relay.
- A static route's `name` is one word: `name to lab` is `% Invalid input`.
- Three times, a console login got no answer for 30 seconds, each time in the first run after another program let go of the port. Each next run logged in at once.
- An interface that joins OSPFv3 with `ipv6 ospf 1 area` takes its other OSPFv3 settings as `ipv6 ospf cost` and so on. `ospfv3 cost` there is `% OSPFv3 interface ..., configured with 'ipv6 ospf ...' style config`.
- `router ospf` prints `max-lsa 12000`, its default. `router bfd` prints nothing at its default of 300 ms and a multiplier of 3.
- In `router bgp`, a `network` prints inside its family's `address-family` block once there is one, and at the top otherwise. `graceful-restart restart-time 300` prints once a neighbor has `graceful-restart`.
- `bgp confederation peers 65002 65003` prints as `65002-65003`.
- `match as-path length` takes 0 to 4000. `>= 101` prints as `>= 101 and <= 4000`, and `>= 6 and <= 6` as `= 6`.
- An IS-IS key on each level prints one `authentication mode md5` without a level, beside a key for each level.
- Inside a configuration session, `show session-config section X` is `% Invalid input`. `show session-config | section X` works.

## On the multi-agent routing model

- `service routing protocols model multi-agent` takes effect at the next reload: `show ip route summary` says `Operating routing protocol model: ribd` and `Configured routing protocol model: multi-agent (will apply after next reboot)` until then. Every routing form above printed the same after the switch moved to multi-agent.
- `show bgp neighbors X` is `% Not supported` under `ribd`, and works under multi-agent. `show ip bgp summary vrf all | json` works under both. `show logging ... | json` is `This is an unconverted command`.
- A port's transmit queues are `tx-queue 0` to `tx-queue 7`. `uc-tx-queue` is `% Unavailable command (not supported on this hardware platform)`. Queue 6 takes `no priority` and `bandwidth percent`. A port and a queue both print `shape rate 10000000 kbps` as `shape rate 10000000`.
- A MAC list prints IPv6's ethertype as `ipv6`: `permit any any 34525` prints as `permit any any ipv6`. An IPv4 list prints protocol 50 as `esp`.
- `pvlan mapping 501,502` prints as `pvlan mapping 501-502`, and a trunk's VLANs 99, 100, 1000, and 1001 as `99-100,1000-1001`: a run of two is a range already.
- `management ssh` prints no `cipher` line at the switch's own list, which holds only AES-GCM and AES-CTR. It prints `mac` and `key-exchange` when they differ from the switch's own.
- `management api http-commands` serves the main table only while no `vrf` block opens another, so a `vrf default` block with `shutdown` doesn't print there. `management ssh` and `management telnet` print it.
- The first SNMPv3 user adds `snmp-server engineID local <id>`, which the switch makes itself.
- `interface Tunnel1` with `tunnel mode gre`, `tunnel source`, and `tunnel destination` is taken and printed as typed. Whether the switch forwards GRE in hardware was not tried, as nothing crossed the tunnel.
- The switch takes a policy-map that matches lists, and its running config prints it, but `show policy-map interface` says `programming: Failed` and the log says `%QOS-3-POLICY_HW_RESOURCE_FULL: Insufficient hardware resources to program the input policy-map`. An empty diff doesn't show it. A policy whose one class is `class-default`, a policer alone, programmed.
