# Arista EOS traps

We saw these on a DCS-7060CX-32S with EOS 4.29.7M, through its serial console at 9600 baud. The last two sections contain facts from the manual, and facts with no recorded source.

## Configuration sessions

- A configuration session (`configure session <name>`) accepts lines but does not apply them.
    - `rollback clean-config` resets the session to the factory default. `show session-config diffs` shows the changes that a commit will make, and `abort` discards the session.
    - `commit timer hh:mm:ss` commits immediately, and rolls back when the time expires. It then logs `%SYS-3-CONFIG_SESSION_COMMIT_TIMER_TIMEDOUT`. Before that time, `configure session <name> commit` confirms the commit. You can enter it from the same login or a different login.
    - Thus do not use `commit timer` to test syntax. Enter the syntax in a session, then use `abort`.
- After a session rejects a line, it continues to accept lines, and a commit then applies the other lines. The apply checks each answer for `% ` and aborts the session at the first one. A line that starts with `! ` is a warning, such as `! Transceiver for interface Et5/1 is not present`.
- In a configuration session, `show session-config section X` is `% Invalid input`. `show session-config | section X` works.
- If an address overlaps the subnet of a different interface, EOS rejects the line immediately: `% Subnet 192.0.2.0 overlaps with existing subnet ...`.

## Secrets, users, and roles

- A `?` opens the help of the CLI immediately, at each position in a line. The line then continues without the `?`. Thus a password with a `?` gets a different value, without an error. Circuit sends the password of a user as its SHA-512 crypt hash. These secrets stop the apply before Circuit sends data:
    - all other secrets that hold a `?` or a line break
    - an SNMP community, the key of a TACACS+ or RADIUS server, or a value of the license for unsupported transceivers, that holds a space
- The factory default has a user `admin` with no password. This user logs in on the console with no password prompt. EOS does not print this user, also not after `rollback clean-config`.

    If a session lists no `admin`, the user comes back. `no username admin` removes the user and prints as `no username admin`. Thus the render writes this line when the config has no user `admin`.

- A login starts at the prompt `>`, which has no privileges, for all user privileges, unless `aaa authorization exec` is set.
    - `enable` without an enable password moves all users to privilege 15.
    - With `enable password sha512 <hash>`, `enable` shows `Password:`, and Circuit replies with `management.privilege_password`.
    - Thus Circuit cannot log in to remove an enable password that is no longer in the config. Remove it manually.
- EOS enforces roles only with `aaa authorization commands all default local`. It does not enforce them on the console unless `aaa authorization serial-console` is set.
    - Also with these lines, the built-in `network-operator` runs all EXEC commands, which include `reload` and `clear`. Its `show running-config` shows the hashes and the SNMP community.
    - On the console, a user `noc` with that role ran `enable` and `configure`.
    - Thus Circuit writes different roles for `operator` and `read-only`: `circuit-operator` and `circuit-read-only`.
- `show running-config` prints a password as `secret sha512 <hash>` with a salt that EOS makes. Thus the same password prints differently after each apply. It prints an SNMP community in clear text.
- An SNMP community accepts the ACL of one family. `snmp-server community X ro ipv6 <acl>` replaces `snmp-server community X ro <acl>`, and a line with the two is `% Invalid input`.
- The first SNMPv3 user adds `snmp-server engineID local <id>`, which the switch makes.

## Console and SSH

- The console is 80 columns wide. When it wraps the echo of a long line, it puts a space in the echo. `terminal width 32767` disables the wrap.
- With the default `management ssh`, the SSH server offers `publickey` and `keyboard-interactive`, not `password`. It asks for the password with one question and does not show the reply. Circuit replies to this question.
- `management ssh` prints no `cipher` line when it has the default list of the switch, which holds only AES-GCM and AES-CTR. It prints `mac` and `key-exchange` when they are different from the defaults of the switch.
- Three times, a console login got no answer for 30 seconds. Each time, this was the first run after a different program released the port. The next run always logged in immediately.
- A switch with no startup-config starts in Zero Touch Provisioning and tries again continuously. `zerotouch cancel` stops Zero Touch Provisioning and reloads the switch. After you save a startup-config, Zero Touch Provisioning does not start again.

## Interfaces

- EOS does not print a setting at its default, and the render does not write these settings:
    - `logging trap informational`
    - `vlan 1`, while its name is `default`
    - `switchport access vlan 1`, and a native VLAN of 1
    - `privilege 1`
- A forced speed prints in its long form. `speed 40g` prints as `speed forced 40gfull`, `10g` as `10000full`, and `1g` as `1000full`. The render writes the long form.
- A QSFP100 port that has no breakout has the name of its first lane, `Ethernet1/1`. The two SFP+ ports are `Ethernet33` and `Ethernet34`, and the management port is `Management1`.
- `show interfaces status` shows the maximum speed of a port only if the port has no transceiver. With a transceiver, it shows the speed of the transceiver (4.29.7M).
- EOS disables an optic that Arista does not support, and logs `TRANSCEIVER-3-DISABLED ... not qualified`. `service unsupported-transceiver <licensee> <key>` permits these optics. Arista makes the key for one company.
    - An apply replaces the full configuration. Thus, without `system.unsupported_transceivers`, an apply removes a license that a person set manually, and the links of these optics go down.
    - A session accepts the line, and the switch prints it with the same two values. An apply through SSH kept the license, and no link changed (DCS-7060CX-32S-R, 4.29.7M).
    - `show interfaces status errdisabled` is empty also while the switch disables such an optic. Read `show logging system | include TRANSCEIVER`, or `show interfaces Ethernet2/1 phy`, which then shows `errDisabled`.
    - After a person set the license, the switch accepted a 100GBASE-LR4 optic that was inserted again. It logged no `not qualified` (DCS-7060CX-32S-R, 4.29.7M). It is not known if the switch enables an optic that stays in its port, or if a reload enables it.
- A LAG is `interface Port-Channel N`. A member joins with `channel-group N mode active` for LACP, or `mode on` for a static LAG. The member keeps its description and speed, and the LAG has the other settings.
- An interface prints its `vrf` before its addresses.
- EOS sends router advertisements on all links with an IPv6 address, unless `ipv6 nd ra disabled` is set. Its default interval is 200 seconds and its default lifetime is 1800, and these do not print. An interval prints in milliseconds: `ipv6 nd ra interval 30` is `ipv6 nd ra interval msec 30000`.
- A VRRP group preempts unless `no vrrp N preempt` is set. It prints `no vrrp N peer authentication`. The render does not write priority 100 and an advertisement interval of one second, which are the defaults of RFC 5798.
- Option 82 on a DHCP relay is `ip dhcp relay information option`, one setting for all relays.
- The switch accepts `interface Tunnel1` with `tunnel mode gre`, `tunnel source`, and `tunnel destination`, and prints them as you typed them. We did not test if the switch forwards GRE in hardware, because no traffic went through the tunnel.
    - A session also accepts OSPFv2, IS-IS, `ip helper-address`, and `dhcp server ipv4` on `interface Tunnel1` (DCS-7060CX-32S, 4.29.7M). No commit tested them. Circuit builds OSPFv2 and IS-IS there with `--experimental`, and rejects the DHCP relay and the DHCP server.
    - On a tunnel, `ip ospf cost 10` and `isis metric 10` print. The hello interval, the dead interval, and the priority do not print at their defaults.
- The VXLAN interface prints `vxlan udp-port 4789`, although that is the default.

## Switching and ACLs

- A standard ACL prints a sequence number on each entry, from 10 in steps of 10. It prints one address as `host <address>`.
- A MAC list uses the names `ip`, `arp`, and `ipv6` for these ethertypes. Thus `permit any any 34525` prints as `permit any any ipv6`. An IPv4 list prints protocol 50 as `esp`.
- A storm-control percent keeps two decimals. `level 0.125` prints as `level 0.13`. A level of 100 has no effect and does not print.
- The default mode of port security is `shutdown`. A MAC address above the limit puts the port down.

    With `switchport port-security violation protect`, an ACL drops the frames of that address, and the port stays up. This line prints in place of `switchport port-security`. A maximum of 1 does not print.

- `spanning-tree mode none` disables spanning tree. A session accepts and prints it (DCS-7060CX-32S, 4.29.7M). No commit tested it. Without this line, the switch runs MSTP from the factory default.
- A port is an edge port when it sees no BPDU (`spanning-tree portfast auto`, which does not print). `no spanning-tree portfast auto` makes it a non-edge port, and `spanning-tree portfast network` also prints that line. A port priority of 128 does not print.
- LLDP runs on all ports from the factory default. `no lldp run` disables it on the full switch. `no lldp transmit` and `no lldp receive` disable it on one port. Thus the render writes `no lldp run` only when LLDP runs on no port.
- `pvlan mapping 501,502` prints as `pvlan mapping 501-502`. The VLANs 99, 100, 1000, and 1001 of a trunk print as `99-100,1000-1001`. Thus two VLANs in sequence print as a range.

## Routing

- The `name` of a static route is one word: `name to lab` is `% Invalid input`.
- An interface that joins OSPFv3 with `ipv6 ospf 1 area` gets its other OSPFv3 settings with the same type of command, such as `ipv6 ospf cost`. On that interface, `ospfv3 cost` is `% OSPFv3 interface ..., configured with 'ipv6 ospf ...' style config`.
- `router ospf` prints `max-lsa 12000`, its default. `router bfd` prints no line at its default of 300 ms and a multiplier of 3.
- In `router bgp`, a `network` prints in the `address-family` block of its family if the config has an `address-family` block, and at the top if not. The block of a different family, such as `address-family evpn`, also moves it. An `aggregate-address` stays at the top. `graceful-restart restart-time 300` prints when a neighbor has `graceful-restart`.
- `bgp confederation peers 65002 65003` prints as `65002-65003`.
- `match as-path length` accepts 0 to 4000. `>= 101` prints as `>= 101 and <= 4000`, and `>= 6 and <= 6` as `= 6`.
- An IS-IS key on each level prints one `authentication mode md5` without a level, together with a key for each level.

## On the multi-agent routing model

- `service routing protocols model multi-agent` has an effect only after the next reload.
    - Before the reload, `show ip route summary` shows `Operating routing protocol model: ribd` and `Configured routing protocol model: multi-agent (will apply after next reboot)`.
    - The render writes this line, and an apply stops while the switch runs a different model.
    - Each line in the section [Routing](#routing) printed the same after the switch moved to multi-agent.
- `show bgp neighbors X` is `% Not supported` with `ribd`, and works with multi-agent. `show ip bgp summary vrf all | json` works with each of the two models. `show logging ... | json` is `This is an unconverted command`.
- `show ip bgp summary vrf all | json` contains the sessions through IPv4. `show ipv6 bgp summary vrf all | json` contains the sessions through IPv6.
- The BGP answers in the tests are from the switch, for two iBGP neighbors that did not come up. The answers for an established session, for a session closed at its limit, and for `clear` have the form that the Arista documents show. We did not test them on a device.
- The transmit queues of a port are `tx-queue 0` to `tx-queue 7`. `uc-tx-queue` is `% Unavailable command (not supported on this hardware platform)`. Queue 6 accepts `no priority` and `bandwidth percent`. A port and a queue print `shape rate 10000000 kbps` as `shape rate 10000000`.
- `management api http-commands` serves the main routing table only while no `vrf` block opens a different table. Thus a `vrf default` block with `shutdown` does not print there. `management ssh` and `management telnet` print it.
- The switch accepts a policy-map that matches lists, and its running config prints it. But `show policy-map interface` shows `programming: Failed`.

    The log shows `%QOS-3-POLICY_HW_RESOURCE_FULL: Insufficient hardware resources to program the input policy-map`. An empty diff does not show this. The switch did program a policy that has only the class `class-default` with a policer.

- The time in the log has no year. The time in `show version | json` is `bootupTimestamp` plus `uptime`.

## From the EOS manual

The source of these facts is the EOS 4.37 manual, which was the newest manual on the web at that time. No test on a switch is on record.

- **ACLs.**
    - `no service configuration access-list symbols` prints the ports of a list as numbers. We found this line only in the 4.37 manual.
    - The manual writes protocol 4 as `ip` and 41 as `ipv6`. These names can also match all packets of the family.
    - Only QoS lists and mirror lists can match a VLAN. MAC lists are only for ports that switch.
- **BGP limits.** Without `maximum-routes`, EOS closes a session at 256000 routes. `maximum-routes 0` removes the limit. A closed session stays closed until `clear ip bgp`.
- **Closed sessions.** A session that is closed at its route limit is `Idle`. The troubleshooting article of Arista gives the reason `MaxPath`, and the manual page of `show ip bgp summary` gives `PfxRcd`. With `warning-only`, the log has no such line.
- **Route maps.**
    - With `continue`, the result is the last statement that matched. Thus a policy with such a rule must end with a statement that matches all routes and denies them.
    - EOS runs the `set` commands after the full route map. Thus each statement matches the route as it was at the start.
    - The maximum sequence number of a prefix list entry is 65535. A metric and a local preference start at 1.
- **OSPF, IS-IS, and BFD.**
    - The manual gives no NBMA links, no point-to-multipoint links, and no BFD for OSPFv3. It gives no `no-summary` for an OSPFv3 area.
    - The manual gives no command that leaks IS-IS level 2 routes into level 1.
    - The OSPFv2 hello and dead intervals have a maximum of 8192 seconds. The default cost and the range cost of an area have a maximum of 65535. An MD5 key ID is from 1 to 255.
    - BFD on IS-IS is for IPv4 routes only.
- **DHCP server.** EOS selects the subnet of a request by the address of the interface. If two subnets overlap, EOS disables them. A subnet has a maximum of two DNS servers, and a lease has a maximum of 2000 days, 23 hours, and 59 minutes.
- **Switching.**
    - `switchport dot1q ethertype` is for the 7280E and the 7500E.
    - VLAN translation and uRPF do not work with a private VLAN, except on some other platforms.
    - DHCP snooping adds Option 82 and has no trusted port. IP source guard binds one IP address to one MAC address and examines only IP packets. ARP inspection uses static source bindings.
- **Quality of service.**
    - On Trident and Tomahawk, the factory maps put 8 DSCPs or one CoS in each traffic class. DSCP 0 to 7 and CoS 0 are in traffic class 1. DSCP 8 to 15 and CoS 1 are in traffic class 0.
    - A queue is strict by default. `no priority` on a queue also makes each queue below it round robin.
    - A port that trusts the DSCP uses the default DSCP of the port for a packet without a DSCP. A port without trust uses its default CoS for each packet. A port that does not trust the CoS writes a new CoS until `no qos rewrite cos`.
    - A port shapes from 8 kbit/s to 40 Gbit/s, in whole kbit/s.
    - QoS policies on an SVI are for the DCS-7500E, 7280E, 7010, 7050X, 7250X, 7300X, and 7020TR, not for the 7060X.
- **GRE.** EOS accepts a maximum of 256 GRE interfaces and 16 different source addresses. A switch cannot have GRE interfaces and VXLAN at the same time.

## Without a recorded source

No source is on record for these facts. Before you use one of them in the adapter, test it on a switch.

- **Users and roles.**
    - A user name starts with a letter or a digit. After that, EOS accepts letters, digits, and `@#$%^&*-_=+;<>,.~`. The CLI reads a `|` as a pipe.
    - The two keys of a user are `ssh-key` and `ssh-key secondary`.
    - A role rule cannot contain a `?`, because the CLI opens its help there. The output filters `redirect`, `tee`, and `append` write files, and `email` sends them. Thus the roles of Circuit do not include these filters.
- **TACACS+ and RADIUS.** EOS sends to a server from an interface, not from an address. It uses the first IPv4 address or the only IPv6 address of that interface. Each VRF has one source interface for all RADIUS servers, and TACACS+ has one. EOS prints the key of a server as a cipher.
- **The API and Telnet.** `management telnet` and `management api http-commands` are shut down until `no shutdown`. In the API, HTTPS is on from the factory default, and `no protocol https` disables it. EOS 4.29 has no ACL for the sources of the API.
- **ACLs.** A list ends with an implicit deny. IPv4 lists and IPv6 lists are different lists, and each family has its command. A list prints a port by its name when EOS knows it, such as `eq ssh`.
- **Control plane.** The control plane uses the default list of EOS until it has a different list. The classes are by function, `copp-system-*`, not by protocol. The ARP class is `copp-system-arp`.
- **BGP.**
    - Without a route map, EOS accepts and announces all routes of a session. An empty route map does not exist on EOS. If a neighbor uses the name of an empty route map, it accepts all routes.
    - EOS activates each IPv4 neighbor for IPv4 routes, and does not activate an IPv6 neighbor for IPv6 routes.
    - EOS sends no communities until `send-community`.
    - `neighbor X ttl maximum-hops 0` drops a packet with a TTL below 255 (GTSM, RFC 5082).
    - In a VRF, BGP uses the address of an interface of that VRF as its router ID. If the VRF has no IPv4 address, there is no router ID.
    - EOS prints a BGP password as a type 7 cipher.
    - `clear ip bgp <neighbor> vrf <vrf>` has the VRF after the address, and opens the two families.
- **Prefix lists.** EOS matches prefix lengths only in a prefix list. It prints the prefix without an operator for the same length, and `eq` for one longer length. It prints `le` when the range starts at that length, and `ge` with `le` for a range that ends below the longest length.
- **Regular expressions.** `_` is a space, the start, or the end. The plain form of a community list has no wildcard.
- **OSPF and IS-IS.**
    - The default OSPF cost of an interface is 10. On an Ethernet port, OSPFv2 calculates it from the reference bandwidth, thus a cost of 10 prints on that port.
    - `passive-interface` accepts no loopback in OSPFv2. On a loopback, OSPFv2 accepts only an area and a cost. OSPFv3 also accepts a network type and a priority.
    - `is-type` does not print when IS-IS runs the two levels.
- **DHCP server.** A subnet prints its reservations first, and then its ranges, name, DNS servers, lease, and gateway. A MAC address prints as `0200.5e00.5301`. EOS has one interface command for each family, `dhcp server ipv4` and `dhcp server ipv6`.
- **Monitoring.**
    - `logging trap` is one level for all collectors. The default level of the log buffer is `debugging`, and it does not print.
    - sFlow samples all ports and LAGs until `no sflow enable` on the interface. A rate below 16384 must have the keyword `dangerous`, and the maximum is 16777215.
    - Connectivity Monitor has one interval for all hosts. The default of 10 seconds does not print, and the maximum is 65535.
    - SNMP replies in the main routing table until `no snmp-server vrf default`.
- **Other services.** A name server has a priority from 0 to 15, and priority 0 does not print. EOS sends ICMP redirects by default. It replies to time queries only with `ntp serve`.
- **Banners.** The text of a banner gets no prompt until the line `EOF`.
- **Internal VLANs.** EOS gives each LAG and each port that routes one VLAN. Without `vlan internal order`, the range is 1006 to 4094, and it does not print.
- **VXLAN.** There is one VXLAN interface, `Vxlan1`, for all segments. It uses the first IPv4 address of its loopback.
