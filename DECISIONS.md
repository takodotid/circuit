# Decisions

These decisions are mandatory. To change a decision, write a new decision with the next number. If a number is missing, a different decision replaced that decision, or we moved it to `AGENTS.md`, or we removed it.

If a decision states that a function is not available "at this time", a newer decision can add the function.

## The language

- **1.** The config of Circuit v1 is declarative TypeScript.
- **2.** Circuit has only devices. Tenants and upstreams are part of the project. A project can build them with a function in its `lib/`.
- **4.** The groups of a device are those of [the model](docs/reference/model.md). Winbox is a reference, not the target.
- **5.** Rules that run in sequence are arrays, without numbers. A project uses `merge` to add the rules of a different file in the correct position.
- **6.** `merge([...])` makes one flat list or one flat map. The field that contains `merge` sets the type of the result.
- **7.** A match field can contain a list. The language has interface sets.
- **8.** The core is `circuit()` (the network) and its `.device()`, `merge`, `literal`, `secret`, and `part(kind, value)` for parts.
- **10.** The rules that Circuit supplies are data in `presets`, not functions.
- **11.** `checks` accepts the checks of Circuit (on, or with settings) and the functions of the project.
- **13.** The description of a rule is optional and short. For a rule with a list, one description is enough.
- **14.** The sessions of one upstream use the same `neighbor_group`, also when the group adds a template on the device.
- **17.** The name of a field shows its function ([the new names](docs/reference/model.md#from-circuit-0x)).
- **22.** The built-in check `untrusted_vlans` checks the trust boundary, with `filtering_devices` and `mixed_links`.
- **25.** Data is in snake_case: each field, each preset, and each variable of a project. Functions are in camelCase. The presets are one `presets` object. (This includes decision 59.)
- **26.** The functions of Circuit and `presets` are globals. Thus the files of a project do not import `"circuit"`. Circuit v1 is a binary. It writes the editor types into `.circuit/types` in the project.
- **33.** If an export to an iBGP neighbor does not write `keep_ours`, Circuit stops.
- **35.** The `prefix` of a static route stays one prefix, not a list.
- **37.** The community scheme is data in `circuit()`, not a function value.
- **38.** `circuit({...})` in `circuit.ts` returns a network value. Each device is a `<network>.device({...})`, with its types from that network. Circuit finds the device files automatically, without an added command. One project can contain more than one network.
- **40.** A static route discards traffic with `blackhole: true`.
- **41.** The rules of a route policy are data objects, with the condition first: `{ if, set, then }` or `{ call }`.
- **42.** A project writes a link at its two ends. Each end is in the file of its device. The file of a device is the only source for that device.
- **43.** `same_vlan_ids` is a built-in check: one VLAN name has one ID on all devices of a network.
- **51.** Each type of rule (route policy, filter, NAT, and ACL) is `{ if, then }`.
- **52.** The field is `interfaces.vlan_interface`, not `interfaces.vlan`. Thus "vlan" always refers to a VLAN.
- **53.** The names of route policies are in lowercase kebab-case, the same as all other names.
- **54.** The recommended name for a network value is its AS, such as `as64500`.
- **55.** Circuit does not add a value that the project does not write. This applies to all parts of Circuit. For example, a person writes the description of a linked port. Circuit can show a warning about a missing description, but it does not write one. Circuit also does not write defaults back to the project.
- **56.** If an interface needs the prefix length, the addresses of a site include it. The files of a project have no template strings.
- **57.** `management.allow` accepts a list of prefixes or the name of an address set. The editor completes the name.
- **58.** `connection.host` is not related to the address of an interface.
- **62.** Circuit has address helpers, such as `address.contains` and `.overlaps`, for the checks of a project.
- **63.** A finding from a check of the project can contain its device and its path. Then Circuit can show the line of the problem.
- **65.** The checks of a project read the resolved network, as the devices run it. They do not change the project.
- **66.** The prefixes of a network are in `circuit({ prefixes })`, for devices, checks, and integrations.
- **72.** The field that contains `merge` sets the type of the result, also in the editor. The editor completes names in `merge`.
- **87.** A newer version of Circuit will also read YAML projects. These projects have one `!ref` tag, and the TypeScript of v1 is their schema ([#167](https://github.com/takodotid/circuit/issues/167)).
- **90.** Project files import each other with a relative path. The `circuit` path alias in `tsconfig.json` is only for `import type`, because the binary does not read `tsconfig.json`.
- **116.** The `next_hop` of a static route is only an address. Write its interface in `interface`, not after `%`. If a platform cannot write an address together with an interface, it rejects them.
- **117.** If a page of the docs shows part of an example, it includes a VitePress region of the example file.
- **119.** RouterOS writes a next hop with its interface as `gateway=<next_hop>%<interface>`. A test on a CCR2216 with RouterOS 7.24.6 showed this.
- **120.** A BGP neighbor or neighbor group enables GTSM (RFC 5082) with `ttl_security: true`, not with `multihop` ([#216](https://github.com/takodotid/circuit/issues/216)).
- **121.** A route reflector marks each iBGP client with `route_reflector_client: true` on its neighbor or neighbor group. It writes its cluster ID in `routing.bgp.cluster_id`. Circuit does not add a cluster ID ([#213](https://github.com/takodotid/circuit/issues/213)).
- **122.** A BGP neighbor or neighbor group gets a default route with `send_default_route: true` (OpenConfig `send-default-route`). The neighbor gets this route independently of its export policy.

    `routing.bgp.aggregates` is a list of `{ prefix, summary_only }` (OpenConfig local aggregates). An aggregate is one route for the more-specific routes that BGP has in its table. The export policy selects the neighbors that get the aggregate. RouterOS has no aggregates and rejects them ([#217](https://github.com/takodotid/circuit/issues/217)).

- **123.** A BGP neighbor or neighbor group enables graceful restart (RFC 4724) with `graceful_restart: true`. `max_prefixes` accepts one of these values:
    - A number, which keeps the session closed.
    - `{ limit, restart_after }`, with `restart_after` in seconds.
    - `{ limit, warn_only: true }`.

    A project cannot write `restart_after` together with `warn_only` ([#216](https://github.com/takodotid/circuit/issues/216)).

- **124.** A route policy has no regular expression for an AS path. It matches these fields:
    - `first_as` (the neighbor that sent the route)
    - `origin_as` (RFC 6811)
    - `as_path_contains`
    - `as_path_length`

    Each of the first three is an AS number, a range `{ min, max }`, or a list of these, the same as `Ports`. Each platform writes them in its syntax.

    `standard_community` and `large_community` accept a list. The rule matches if one item of the list matches. In a community, `*` matches all values of a part.

    `presets.bogon_asns` is the list from the NLNOG BGP Filter Guide. It is not part of `presets.bgp_sanity` ([#217](https://github.com/takodotid/circuit/issues/217)).

- **125.** A routed interface checks source addresses with `urpf: { ipv4, ipv6 }`. Each value is `"strict"` or `"loose"` (RFC 3704, OpenConfig `urpf/mode`). Without `urpf`, the device keeps its default.

    Source-based RTBH (RFC 5635) is a blackhole route on a device with uRPF enabled. There is no field for it. If a platform has one setting for many interfaces, it writes the setting only when all the interfaces have the same value ([#218](https://github.com/takodotid/circuit/issues/218)).

- **126.** `system.aaa` checks logins with TACACS+ (RFC 8907) or RADIUS (RFC 2865, RFC 2866) servers. It uses the names of OpenConfig:
    - `tacacs` or `radius` contains the servers. Each server is `{ address, secret_key, source_address }`. A RADIUS server also has `auth_port` and `acct_port`.
    - `remote_role` is the role of each user that a server accepts.
    - `accounting_events` contains one or more of `login` and `command`. The accounting goes to the same servers.

    The device first looks for the name of the user in `system.users`. If the name is not there, the device queries the servers in sequence. There is no `timeout`, because FortiOS has no timeout for each TACACS+ server ([#214](https://github.com/takodotid/circuit/issues/214)).

- **127.** `type` makes an OSPF area a stub area or an NSSA. `no_summaries` makes it a totally stubby area. `stub_default_cost` is the cost of the default route from its border router. Circuit does not add a cost, and `validate` shows a warning if the cost is missing.

    An OSPF interface has `hello_interval` and `dead_interval` in seconds. It also has `authentication: { algorithm, key_id, key }`, with `md5` or HMAC-SHA (RFC 5709), only for OSPFv2 ([#224](https://github.com/takodotid/circuit/issues/224)).

- **129.** `ipv6_ra` accepts `true`, or the contents of the advertisements (RFC 4861) with the names of OpenConfig:
    - `interval` and `lifetime`.
    - `prefixes`, a list of `{ prefix, valid_lifetime, preferred_lifetime, disable_autoconfiguration }`. Without `prefixes`, the device announces each IPv6 network of the interface.
    - `dns_servers` and `dns_search_list` of RFC 8106.

    If the project does not write a value, the device uses its default. Some platforms need the minimum interval together with the maximum interval. On these platforms, Circuit writes a third of the maximum as the minimum, as in RFC 4861 ([#221](https://github.com/takodotid/circuit/issues/221)).

- **130.** A router in a BGP confederation (RFC 5065) writes its member AS in `routing.bgp.asn`. It also writes `routing.bgp.confederation: { identifier, member_as }`, with the names of OpenConfig. `member_as` contains only the other member ASes. If the `remote_as` of a neighbor is one of them, the neighbor is in the confederation, as in OpenConfig.

    Circuit rejects a confederation on RouterOS, because RouterOS 7.24 shows the identifier to neighbors in the confederation ([#213](https://github.com/takodotid/circuit/issues/213)).

- **131.** `stp.bpdu_guard` and `stp.guard: "root"` are the spanning tree guards of a port, with the names of OpenConfig. `switching.dhcp_snooping` and `switching.ra_guard` (RFC 6105) apply to all switched ports of the device. Only a port with `dhcp_trusted` accepts DHCP offers, and only a port with `ra_trusted` accepts router advertisements.

    Circuit does not have DHCPv6 snooping, dynamic ARP inspection, QinQ, or private VLANs at this time ([#220](https://github.com/takodotid/circuit/issues/220)).

- **132.** `monitoring.snmp.traps` contains the trap receivers (RFC 3416). Each receiver is `{ address, port }`, with a `community` for version 2c or a `user` of `snmp.users` for version 3. Each receiver gets all traps that the platform sends. RouterOS and FortiOS send only traps, thus there are no informs.

    A syslog collector sends through TLS (RFC 5425) with `transport_security: { ca_certificate }`, the name in OpenConfig. The CA is one of `system.certificates`.

    `flow_export` accepts `active_timeout` and `idle_timeout` of RFC 6728, in seconds. Only NetFlow v9 and IPFIX have them.

    Circuit does not have active probes at this time, because each platform has a different structure for its probes ([#225](https://github.com/takodotid/circuit/issues/225)).

- **133.** `services.dhcpv6_server` is a DHCPv6 server (RFC 8415) for each interface. It has these keys:
    - `pool` contains the first and the last address that the server gives (IA_NA). The two addresses are in a network of the interface.
    - `prefix_delegation: { pool, prefix_length }` gives prefixes (IA_PD).
    - `dns` and `lease_time`.

    Without `pool` and without `prefix_delegation`, the server gives only `dns` (stateless). `dhcp_server` is only for IPv4. OpenConfig has no model of a DHCP server.

    `ipv6_ra` sets the M and O flags with `managed` and `other_config` of OpenConfig. Circuit does not add these flags. If the flags do not tell hosts to use the DHCPv6 server, `validate` shows a warning ([#221](https://github.com/takodotid/circuit/issues/221)).

- **134.** `switching.arp_inspection` is dynamic ARP inspection on all switched ports of the device. It compares ARP packets with the data from `dhcp_snooping`, thus it needs `dhcp_snooping`. A port with `dhcp_trusted` accepts ARP without a check, as on Junos. There are no static bindings, thus a host with a static address needs a trusted port ([#220](https://github.com/takodotid/circuit/issues/220)).
- **135.** A project writes a private VLAN (RFC 5517) on each of its secondary VLANs in `switching.vlans`, as `private_vlan: { primary, type }`. The `type` is `isolated` or `community`.

    The access VLAN of a port makes the port isolated or puts it in a community. A promiscuous port is an access port, a trunk, or the VLAN interface of the primary VLAN. A secondary VLAN has only access ports, thus no trunk transmits a private VLAN between switches. RouterOS isolates the ports with a split horizon, and has no communities ([#220](https://github.com/takodotid/circuit/issues/220)).

- **136.** A QinQ port is a port or LAG with `qinq_vlan`. Each frame that comes in gets the tag of that VLAN as its outer tag. Trunks transmit the VLAN the same as all other VLANs. The outer tag is 0x8100, not 0x88a8 of IEEE 802.1ad, because a QFX5100 on Junos 21.4 cannot change it.

    DHCP snooping, ARP inspection, and RA guard do not examine the frames of a QinQ VLAN, and a QinQ VLAN has no VLAN interface. There is no selective QinQ, VLAN translation, or QinQ VLAN interface ([#220](https://github.com/takodotid/circuit/issues/220)).

- **137.** `routing.isis` is IS-IS (ISO/IEC 10589, RFC 1195) with the names of OpenConfig. It has these keys:
    - One `net`.
    - `level_capability`: `level-1`, `level-2`, or `level-1-2`.
    - `address_families`, in one topology (RFC 5308).
    - `interfaces`. Each interface has `metric`, `passive`, and `network`, the same as in OSPF.

    The project writes each interface in full, and the metrics are always wide (RFC 5305). There is no authentication, because RouterOS 7.24 does not have it. Circuit does not have route leaks between levels, the overload bit, multi-topology, or BFD at this time ([#224](https://github.com/takodotid/circuit/issues/224)).

- **138.** A BGP neighbor or neighbor group writes its VRF in `vrf`. There is no BGP block for each VRF. An interface or a static route writes the name of its VRF with the same key (the interface `network-instance` of OpenConfig).

    The session learns routes into the VRF. It announces only the routes that are in the VRF, and this also applies to `originated_prefixes`. FortiOS 6.2 has no VRF for BGP and rejects the key ([#219](https://github.com/takodotid/circuit/issues/219)).

- **139.** `routing.vrf_imports` is a list of `{ from, to, policy }`. Each item selects the routes that one VRF gets from a different VRF through a route policy. The main routing table, `main`, can also get or give routes. This is the inter-instance import policy of OpenConfig, without route targets, and with one import for each pair of tables.

    RouterOS leaks the routes through the VPN table of BGP, and only between VRFs. There, Circuit makes the number of each route target from the position of its import. FortiOS 6.2 cannot leak routes between VRFs and rejects the key ([#219](https://github.com/takodotid/circuit/issues/219)).

- **140.** IS-IS signs all packets that it sends, also the hellos, with HMAC-MD5 (RFC 5304). This replaces "no authentication" in decision 137.

    `routing.isis.authentication: { key }` signs all levels that the device runs. As an alternative, `routing.isis.levels`, the levels of OpenConfig, contains a key for each level. A project can write only one of the two keys. There is no HMAC-SHA (RFC 5310) and no hello key for each interface at this time.

    FortiOS gets an MD5 key only from a key chain. Thus Circuit writes one key chain for each level, `circuit-isis-l1` and `circuit-isis-l2`. RouterOS 7.24 has no IS-IS authentication and rejects the keys ([#224](https://github.com/takodotid/circuit/issues/224)).

- **141.** `routing.isis.overload_bit` sets the overload bit (ISO/IEC 10589), `lsp-bit/overload-bit/set-bit` of OpenConfig. The `bfd` of an IS-IS interface runs BFD for each family that IS-IS routes. It uses the timers of `routing.bfd`, the same as in OSPF.

    There is no temporary overload bit after a restart (RFC 3277) and no BFD TLV (RFC 6213). RouterOS 7.24 does not have the overload bit or BFD for IS-IS, and rejects the two keys. FortiOS 6.2 rejects BFD ([#224](https://github.com/takodotid/circuit/issues/224)).

- **142.** OSPF runs in a VRF with `routing.ospf.vrf`, the same as a BGP neighbor with `vrf` (138). All OSPF interfaces route in that VRF, and OSPF uses the router ID of the device there. A device runs one OSPF process. Thus Circuit does not have OSPF in the main routing table together with OSPF in a VRF at this time. FortiOS 6.2 has no VRF for OSPF and rejects the key ([#219](https://github.com/takodotid/circuit/issues/219)).
- **143.** A service of the device writes the name of its VRF in `vrf`, as in decision 138:
    - Each management service and `monitoring.snmp` answer in that VRF.
    - The device connects to `system.ntp`, `system.dns`, a syslog collector, and a RADIUS server through that VRF. This is the same as the `network-instance` of a server in OpenConfig.
    - A DHCP server runs in the VRF of its interface.
    - TACACS+ servers, flow collectors, and the NTP and DNS servers that the device runs stay in the main routing table at this time.

    Junos has no VRF for SSH and its other services, and connects to a resolver only through `mgmt_junos`. FortiOS 6.2 has a VRF for none of these services. Each platform rejects the parts that it does not have ([#219](https://github.com/takodotid/circuit/issues/219)).

- **144.** `services.pppoe_server` is a PPPoE server for subscribers (RFC 2516) on its `interfaces`. It has `service_name`, `local_address`, `mtu`, and also `pool` and `dns` with the syntax of `dhcp_server`.

    Its `radius` servers have the syntax of `system.aaa.radius`. They check each subscriber (RFC 2865). They also get the accounting of the subscriber (RFC 2866), and an update each `acct_interim_interval` seconds (RFC 2869). `dynamic_authorization` lets the servers stop or change a session (RFC 5176).

    Subscribers and their rates are in RADIUS. Circuit writes no local user or rate, and removes those that it finds. Some platforms have one RADIUS setting for PPP. They write it only when all their PPPoE servers have the same value, as in decision 125 for uRPF.

    Circuit does not have IPv6 prefix delegation through PPP, IPoE, or session interface sets at this time ([#226](https://github.com/takodotid/circuit/issues/226)).

- **145.** A port, a LAG, or a VLAN interface limits its traffic with `rate_limit`. `input` is the traffic that comes in, and `output` is the traffic that goes out.

    Each direction is a rate, or `{ cir, bc }`. With only a rate, the device sets the burst. `cir` and `bc` are the committed rate and the burst in bytes of RFC 2697, with the names of OpenConfig. The `rate` of an ACL rule accepts the same values.

    The platforms are different:
    - The policer of Junos needs a burst. Thus Junos rejects a rate without a burst.
    - If a platform has no setting for a burst, it rejects `bc`.
    - RouterOS limits traffic with a simple queue. Traffic on a bridge port, on the fast path, or with hardware offload bypasses that queue. Thus Circuit rejects the limit there.
    - FortiOS 6.2 uses shared shapers and shaping policies, because the NP6 offload ignores `inbandwidth`.
    - VRP is experimental.
    - Raisecom ROS rejects `rate_limit`.

    Circuit rejects `shaping` together with `rate_limit.output`. It does not have classification, marking, or queues at this time ([#215](https://github.com/takodotid/circuit/issues/215)).

- **146.** `routing.mpls.ldp` runs MPLS (RFC 3031) with labels from LDP (RFC 5036) in the main routing table. It uses the names of OpenConfig: `lsr_id` and `interfaces`. `interfaces` contains the ports and interfaces that forward MPLS and run LDP.

    The LSR ID is the address of a loopback that OSPF or IS-IS announces. LDP sessions run between LSR IDs. Junos gets the LSR ID from `routing.router_id`, thus the LSR ID and the router ID are one address there.

    Junos is experimental: the QFX5100 accepted the statements in `commit check`, but has no license to run them. FortiOS has no MPLS. VRP and Raisecom ROS reject it until Circuit builds it for them. Circuit does not have targeted LDP, label filters, RSVP-TE, segment routing, or VPNs at this time ([#222](https://github.com/takodotid/circuit/issues/222)).

- **147.** A source `snat` shares a pool between subscribers with `to_pool` and `port_set_size`. These are the external address pool and the `port-set-size` of RFC 8512, and the mapping is the deterministic mapping of RFC 7422.

    `if.src` is one IPv4 prefix. Each of its addresses always gets the same pool address with the same block of ports. Each pool address has the same number of subscribers. The blocks start at port 1024 and have the sequence of the addresses. Other protocols go out from the same pool address.

    RouterOS uses the MikroTik procedure: a jump chain for each pool address, with two source NAT rules for each subscriber. One rule is for TCP and one is for UDP. On RouterOS, Circuit shows a warning for more subscribers than a /20, the largest number in a test.

    FortiOS rejects it, because its fixed port range pool can move a session out of its block. Circuit does not have port block allocation with logs, NAT64, or a lookup command at this time ([#227](https://github.com/takodotid/circuit/issues/227)).

- **148.** `interfaces.ipsec` is a route-based IPsec tunnel (RFC 4301). It is an interface, the same as `gre`, thus BGP or OSPF can run through it. It authenticates with `pre_shared_key`, and only with IKEv2 (RFC 7296), because RFC 9395 deprecates IKEv1.

    `ike` and `esp` list each algorithm with its IANA name. They accept only the algorithms that RFC 8247 and RFC 8221 mark as MUST or SHOULD. Thus they accept AES-CBC with `integrity`, AES-GCM without it, and Diffie-Hellman groups with their numbers. Without `esp.pfs_group`, there is no PFS. `presets.ipsec_rfc8247` contains the IKE algorithms that RFC 8247 makes mandatory.

    A tunnel has no `vrf` or `mtu` at this time. Circuit does not have certificates or remote access at this time. RouterOS rejects the tunnel, because its XFRM interfaces, new in 7.25, disconnected a router in a test. Switches that do not encrypt the traffic that they forward also reject it ([#223](https://github.com/takodotid/circuit/issues/223)).

- **151.** An L3VPN (RFC 4364) is a VRF with `route_distinguisher` and `route_targets: { import, export }`. These are the `route-distinguisher` and the import and export route targets of an OpenConfig network instance. Its BGP neighbors have `vpnv4` or `vpnv6` (RFC 4659) in `address_families`.

    A VRF sends all its routes with its export targets: connected routes, static routes, and routes from its OSPF or BGP. It accepts the VPN routes that have an import target. There are no policies for each VRF at this time. Route targets select the VPN routes. Thus the `import_policy` and `export_policy` of a neighbor apply only to its `ipv4` and `ipv6` routes.

    `validate` checks these conditions:
    - The values have the syntax of RFC 4364, RFC 4360, and RFC 5668.
    - Each VRF has a different route distinguisher.
    - A VPN session is iBGP, in the main routing table, from `routing.mpls.ldp.lsr_id`. Inter-AS VPNs are not available at this time.

    The platforms are different:
    - RouterOS writes a `/routing bgp vpn` entry for each VRF. A test on RouterOS CHR in CI showed this. RouterOS rejects `vpnv6`, because the `vpnv6` routes stayed unreachable in the test. RouterOS also rejects `vrf_imports` together with an L3VPN, and a prefix limit on a VPN session.
    - Junos rejects L3VPNs while its MPLS is experimental.
    - FortiOS has no MPLS.
    - Circuit does not have L3VPNs for VRP and Raisecom ROS ([#222](https://github.com/takodotid/circuit/issues/222)).

- **152.** `interfaces.pseudowire` is an Ethernet pseudowire (RFC 4448) to a different PE. LDP signals it with the PWid FEC (RFC 8077). It has `peer`, the LSR ID of the far PE, and `pw_id`. These are `remote-system` and `virtual-circuit-identifier` of OpenConfig.

    A pseudowire is a port in its `access_vlan`, and it sends its frames without the tag of the VLAN (raw mode). A pseudowire and the port of a customer in one VLAN make a VPWS. More than one pseudowire in one VLAN makes a VPLS that LDP signals (RFC 4762). All pseudowires are in one split horizon. Thus a frame from one pseudowire does not go out through a different one.

    `validate` makes sure that the device has `routing.mpls`, and that two pseudowires to one peer do not have the same `pw_id`. It also makes sure that the `peer` is an IPv4 address, and is not the LSR ID of the same router. If the peer is in the project, the peer must have a pseudowire back with the same `pw_id`.

    RouterOS writes a VPLS interface with `cisco-static-id`, the PWid FEC of MikroTik, and a bridge port with its horizon. A test on RouterOS CHR in CI showed this. An active pseudowire decreases the MTU of each VLAN interface on its bridge to 1496. Thus, with a pseudowire, RouterOS needs an `mtu` of 1496 or less on each VLAN interface. Circuit does not decrease the MTU automatically.

    Junos rejects a pseudowire while its MPLS is experimental, and FortiOS has no MPLS. Circuit does not have pseudowires for VRP and Raisecom ROS. These are not available at this time ([#222](https://github.com/takodotid/circuit/issues/222)):
    - a pseudowire with `qinq_vlan` or tagged VLANs
    - an MTU for the pseudowire
    - the control word
    - a VPLS that BGP signals
    - a pseudowire in a private VLAN

- **153.** `liveness_check: { interval, retries }` of an IPsec tunnel is the liveness check of IKEv2 (RFC 7296 §2.4), also known as dead peer detection. Without this key, the device uses its default liveness check.

    `nat_traversal: "always"` puts ESP in UDP (RFC 3948), also without a NAT. Without this key, ESP goes in UDP only when IKE finds a NAT (RFC 7296 §2.23). The device sets the interval of the NAT keepalive.

    As an alternative to `pre_shared_key`, a tunnel accepts `certificate`, one of `system.certificates` with its key. Then the tunnel also has `ca_certificate`, the CA that signed the certificate of the peer. The syntax is the same as in `transport_security` of a syslog collector. The device accepts all certificates that the CA signed. The two ends authenticate with the same method.

    When a peer sends no traffic, FortiOS checks the peer with `dpd on-idle`. It accepts only a certificate that the CA signed, through a `user peer` with the name of the CA. These are not available at this time ([#223](https://github.com/takodotid/circuit/issues/223)):
    - a match on the name of the peer, revocation lists, and OCSP
    - policy-based tunnels, IKEv1, and remote access
    - tunnels on RouterOS

- **154.** `interfaces.pppoe_client` is a PPPoE client (RFC 2516). It is an interface, the same as `gre`, thus a static route, a NAT rule, or a filter rule can point to it. It runs on its `interface`: a routed port, a LAG, or a VLAN interface. It logs in with `user` and `password`, and with `service_name` and `mtu` if the project writes them.

    The server gives the client its IPv4 address (IPCP, RFC 1332), thus the client has no `addresses`. The client adds no default route. For a default route, write a static route with `interface`. The client uses `system.dns`, not the resolvers of the server, the same as `dhcp_client`. It has no `vrf` at this time.

    FortiOS has a PPPoE client, but Circuit rejects this key on FortiOS until there is a test of the client. The switches of Junos, VRP, and Raisecom ROS have no PPPoE client ([#226](https://github.com/takodotid/circuit/issues/226)).

- **155.** IPv6 through PPPoE is a prefix that DHCPv6 (RFC 9915) delegates through the session (IPv6CP, RFC 5072), with the names of decision 133. This replaces that part of decision 144, which had no IPv6 prefix delegation.

    `services.pppoe_server.prefix_delegation` is the `{ pool, prefix_length }` of `dhcpv6_server`. With `interfaces.pppoe_client.prefix_delegation.interfaces`, the client requests a prefix. It gives each interface in the list a /64 of that prefix, as in RFC 7084 for a home router. The project writes the last 64 bits of the router address on each interface, such as `{ home: "::1" }`, because Circuit does not add values.

    Circuit has no code and no test for these at this time:
    - a prefix hint
    - a prefix that RADIUS sends (RFC 4818)
    - a prefix for the session (SLAAC through PPP)

    IPoE and session interface sets are also not available at this time ([#226](https://github.com/takodotid/circuit/issues/226)).

- **156.** A field can show a function that a device always runs and cannot stop. Raisecom ROS answers time queries when it gets time from servers, and has no setting to stop this. Thus `services.ntp_server` writes no command there. If the project has `system.ntp` without `services.ntp_server`, Circuit shows a warning and does not add the field (55).

    Raisecom ROS limits ports and LAGs with `rate_limit` (145). With only a rate, the switch uses its default burst: one second at the rate, with a maximum of 4096 kB. `bc` is an integer number of kB of 1000 bytes.

    The BPDU guard of Raisecom ROS is one setting for the full switch, and the switch finds edge ports automatically. Thus, with `bpdu_guard`, the project writes `edge` on each port that runs spanning tree ([#215](https://github.com/takodotid/circuit/issues/215)).

- **158.** Each pool has `port_allocation`, which sets how each subscriber gets its ports. `deterministic` is the mapping of decision 147. `dynamic` is the port range allocation of RFC 8512.

    In a dynamic pool, the device gives a block of `port_set_size` ports to a subscriber when the subscriber needs one. The maximum is `port_sets_per_subscriber` blocks (RFC 6888 REQ-4). The device releases a block after the last connection of the block stops. The `if.src` of a dynamic pool can be each type of match.

    Only the log of the blocks on the device can identify a subscriber, thus `circuit nat lookup` refers to that log. If no syslog collector gets the log, the platform shows a warning. The config of a deterministic pool is its record (RFC 7422), thus Circuit logs no translation.

    FortiOS writes a `port-block-allocation` pool with a name from its prefix. A test on a FG-3700D on 6.2.2 showed this. FortiOS writes a log at the notice level for each block that it allocates and releases. FortiOS continues to reject a deterministic pool. We examined the fixed port range algorithm of Fortinet again. When the ports of a subscriber are full, the algorithm moves a session out of the range of that subscriber.

    RouterOS rejects a dynamic pool, because it has no port block allocation. These are not available at this time ([#227](https://github.com/takodotid/circuit/issues/227)):
    - an idle timeout for a block
    - logs while a subscriber holds a block
    - NAT64 and DNS64

- **159.** `qos.marking` marks the packets that a device routes. It is the classifier and marker of RFC 2475, as a list of `{ if, then }` rules in sequence. The first rule that matches marks a packet. If no rule matches a packet, the packet keeps its DSCP.

    A rule has the same matches as a firewall rule, but without the state of the connection and without TCP flags. It also matches `dscp`, the DSCP that a packet comes in with. `then` is `{ dscp, pcp }`. One of the two fields is enough. The DSCP is its name in the IANA DSCP registry, not a number. The PCP is an IEEE 802.1Q priority, 0 to 7, which only a VLAN tag contains.

    `qos` is a group, the same as in OpenConfig. Thus the group can also contain classes, queues, and schedulers, and the `then` of a marking rule can contain the name of a class.

    RouterOS marks packets in the forward chain of the mangle table. A test on RouterOS CHR in CI showed this. RouterOS rejects marking together with the fast path or hardware offload, because those packets bypass that chain. Circuit does not have marking for Junos, FortiOS, VRP, and Raisecom ROS. These are not available at this time ([#215](https://github.com/takodotid/circuit/issues/215)):
    - trust settings on a port
    - classification with the PCP
    - queues, WRED, and hierarchical shaping

- **160.** `routing.isis.multi_topology` routes IPv6 in a separate topology from IPv4 (RFC 5120, MT ID 2). Without it, IPv4 and IPv6 use one topology (RFC 5308), as in decision 137. Thus `address_families: ["ipv4", "ipv6"]` without the key is one topology. With the key, `ipv6` must be in `address_families`.

    The one `metric` of an interface applies to the two topologies. A metric for each topology is not available at this time.

    Junos writes `topologies ipv6-unicast`, and is experimental: the only test was `commit check` on a QFX5100, the same as for MPLS. RouterOS 7.24 and FortiOS 6.2 route IPv6 only in the topology of IPv4, and reject the key.

    The examples validate without `--experimental`. Some keys, such as this one, are experimental on all platforms that have them. Thus the examples do not contain such a key. A test makes sure that each key is in an example, and the test has a list of the keys that are not ([#224](https://github.com/takodotid/circuit/issues/224)).

- **308.** `firewall.malformed: "drop"` discards packets before all rules. It discards the packets that do not agree with their protocol, and the packets that the standards tell a device to discard by default:
    - LAND attacks
    - TCP flags that no stack sends together
    - incorrect checksums
    - the IPv6 sources and destinations that RFC 4291 rejects
    - the options that RFC 7126 and RFC 9288 tell a device to discard

    A packet that is only unusual, such as a SYN with data, goes through.

    `system.cpu_protection` limits the traffic to the CPU, as in RFC 6192 for the protection of a control plane. Each type of traffic accepts `{ pps }`, packets for each second: `tcp_syn`, `tcp`, `udp`, `icmp`, `sctp`, `esp`, `fragments`, `other_ip`, `arp`, and `other_l2`. If the project does not write a type, that type keeps the limit of the device.

    Without one of the two keys, the default protection of the device applies. On FortiOS, that is the factory NP6 settings, and the plan restores them. FortiOS writes the two keys on each NP6 chip. The keys are experimental there, because there was no test with a flood. `ipv4-proto-err` and `ipv6-proto-err` of FortiOS are for a protocol that the chip does not process, thus `malformed` does not change them. The other platforms reject the two keys ([#472](https://github.com/takodotid/circuit/issues/472)).

- **309.** `firewall.flood_limits` is a list of `{ if, limits }` rules in sequence. The device applies these limits before all filter rules. Traffic uses the first rule that it matches. `if` matches `in_interface`, addresses, and `protocol`.

    Each limit counts each address independently:
    - `tcp_syn`, `udp`, `icmp`, and `sctp` count the packets to one destination in each second.
    - `tcp_syn_from_source` counts the SYN packets from one source in each second.
    - `new_udp_sessions_from_source` counts the new sessions from one source in each second.
    - `sessions_to_destination` and `tcp_sessions_from_source` count the sessions that are open at the same time, to or from one address.

    `then` is `log` or `drop`, and `tcp_syn` also accepts `syn_proxy` (RFC 4987). The device writes a log for all these actions. With `drop`, `block_source_minutes` discards all traffic from the source for that number of minutes.

    FortiOS writes a DoS policy for each rule and family, on one interface, and its 18 anomalies are the 18 limits. `syn_proxy` and `block_source_minutes` are experimental there. The other platforms reject flood limits ([#471](https://github.com/takodotid/circuit/issues/471)).

- **310.** An address set with the value `"external"` gets its members from a source external to Circuit. An example is a DDoS detector that adds an address during an attack on that address, and removes it after the attack. Circuit creates the set empty, and rules can use its name. `diff` and `apply` do not change its members, and Circuit shows a warning about this. `management.allow` must not use such a set, because then Circuit cannot know who can connect to the device.

    RouterOS writes no entry of the list and does not change the entries on the router.

    FortiOS writes a group for each family, also when no rule uses its name, with the comment "Members written outside Circuit". The plan identifies the group from that comment. It does not change the members or their address objects. FortiOS 6.2.2 rejects a group without a member, thus a new group contains `none`. That is the factory object for no address, 0.0.0.0/32 and ::/128. It is the only placeholder that Circuit writes.

    Junos, VRP, and Raisecom ROS reject an external set ([#474](https://github.com/takodotid/circuit/issues/474)).

- **161.** `vlan_translation` of a port is the VID translation of IEEE 802.1Q. In `[{ from, to }]`, a frame with the tag `from` on the cable is in VLAN `to`. A frame of VLAN `to` goes out with the tag `from`. Each `to` is one of the `trunk_vlans` of the port, thus all guards and checks of the VLAN continue to apply.

    A port has each `from` and each `to` only one time. A `from` cannot be the ID of a VLAN on the port.

    The platforms are different:
    - Junos writes `vlan-rewrite translate`, and rejects it together with a native VLAN, because the switch shows a warning about that. It is experimental there: the only test was `commit check` on a QFX5100. One report states that a QFX5100 on 17.4 did not translate with it. Thus no example contains it, as in decision 160.
    - RouterOS changes a VLAN ID only when a frame comes in, with a switch rule that is correct only between two ports. Thus RouterOS rejects the key.
    - Circuit does not have it for VRP and Raisecom ROS at this time.
    - The ports of FortiOS route.

    The outer tag of a QinQ port stays 0x8100 (decision 136) until a QFX5100 runs Junos 22.4 or newer. Junos 22.4 is the first version that sets 0x88a8 ([#305](https://github.com/takodotid/circuit/issues/305)).

- **162.** On VRP, a hardware ACL (`switching.acls`) is an advanced ACL and an advanced ACL6, with a name. `traffic-filter ... inbound` applies it on each port with `ingress_acl`. The switch checks the traffic that comes in, switched or routed, against the rules in sequence. It accepts the traffic that no rule matches.

    A CloudEngine has no equivalent of `firewall.filter`, thus VRP rejects each chain:
    - A traffic filter in a VLAN also applies to the traffic that the switch bridges, thus it is not equivalent to `forward`.
    - The attack defense of V200R005 filters traffic to the switch only with a blacklist, thus there is no equivalent of `input`.
    - No function filters the traffic that the switch sends.

    The ACLs are stateless. `tcp-flag established` matches ACK or RST, and does not match UDP or ICMP replies. Thus it is not equivalent to `connection_state`.

- **163.** On VRP, a DHCP server is a global address pool with the same name. The pool has its gateway, its network, and its reservations as static bindings. It has an exclusion for the addresses that are not in its range. It has no exclusion for the gateway and the reservations, because the switch excludes them automatically. A pool in a VRF contains the name of the VRF.

    V200R005 has no line that binds a pool to an interface. Thus a DHCP server stays experimental until a client gets an address from one. V200R005 has no field for the description of a reservation, thus VRP rejects it.

- **164.** `monitoring.probes` contains ICMP echo probes, the ping test of RFC 4560. The device runs them automatically, keeps their results, and shows each result with the name of its probe. A probe is `{ target, interval }`, with `source_address` and `vrf`. `interval` is `pingCtlFrequency` of RFC 4560, the integer number of seconds between tests.

    Each platform sets the number of requests in a test and the condition for a target that is down, because Circuit does not add values. Circuit only configures a probe: no script, route, or interface uses its result.

    The platforms are different:
    - RouterOS writes a Netwatch probe of `type=icmp`. A test on RouterOS CHR in CI showed this.
    - FortiOS writes a link monitor without `srcintf`. Thus the probe uses the routing table. When a probe gets no answer, it changes no route and no interface. A test on a FortiGate 3700D showed this. A probe has no VRF there.
    - Junos writes an RPM test of owner `circuit`, the name in its DISMAN-PING-MIB rows. It is experimental: the only test was `commit check` on a QFX5100.
    - VRP rejects probes. NQA shows a prompt before it changes an active test, and deletes a test only after the test stops.
    - The documentation of Raisecom ROS shows no ICMP probe.

    TWAMP (RFC 5357) and actions that use a probe result are not available at this time ([#306](https://github.com/takodotid/circuit/issues/306)).

- **166.** `ranges` of an OSPF area contains the prefixes that its border router announces as a summary of the networks of the area (RFC 2328, section 3.5). Each range is `{ prefix, advertise }` with the names of RFC 9129. The project always writes `advertise`, because RFC 2328 gives each range the status Advertise or DoNotAdvertise.

    A range applies to the OSPF version of its family. Its cost is the largest cost of the routes in it, as in RFC 2328. A specified cost is not available at this time.

    A project writes the `priority` of an OSPF interface (RFC 2328, section 9.4) only where OSPF elects a DR. `network` also accepts `point-to-multipoint` and `non-broadcast` of RFC 9129. `neighbors` contains the addresses to which a link sends its hellos. An NBMA link must have `neighbors`, and a point-to-multipoint link can have them. The two link types are only for OSPFv2, because the link-local address of an OSPFv3 neighbor identifies it.

    RouterOS writes all of these. A test on RouterOS CHR in CI showed this. Junos, FortiOS, VRP, and Raisecom ROS reject them until one of their devices runs them ([#224](https://github.com/takodotid/circuit/issues/224)).

- **167.** OSPF virtual links (RFC 2328, section 15) are not available at this time. RouterOS 7.24 does not have them, thus no device in the tests of Circuit runs one. When a platform has them, they will have the names of RFC 9129. The project will write them in the backbone, each with its transit area and the ID of the other router ([#224](https://github.com/takodotid/circuit/issues/224)).
- **168.** A route policy selects the VPN routes that a VRF accepts and sends, and the labels that LDP accepts and gives. This is the same as for the routes of a BGP neighbor. This replaces two parts of decisions 151 and 146: that there are no policies for each VRF, and that label filters are not available.

    `import_policy` and `export_policy` of a VRF are the inter-instance `import-policy` and `export-policy` of OpenConfig. Route targets continue to select the VPN routes that a VRF can accept (RFC 4364, section 4.3.1). The import policy selects from those routes. The export policy selects the routes of the VRF that go out with its export targets. Each policy must have the route targets of its direction.

    `routing.mpls.ldp.import_policy` and `export_policy` are the `import` and `export` of LDP in Junos. They can match only the prefix of a label. Thus their rules match only `family`, `prefix`, `prefix_set`, and `prefix_length`, and set no value. This also applies to the policies that they call. As in all policies, the device rejects a label that no rule accepts. Label policies for each neighbor are not available at this time.

    RouterOS writes the policies of a VRF as `export.filter-chain` and `import.filter-chain` of its VPN entry. It writes the LDP policies as `/mpls ldp accept-filter` and `advertise-filter`, with a filter for each prefix. After a change of the filters, Circuit restarts LDP, because an open session keeps its initial filters. Tests on RouterOS CHR in CI showed the two types of policy.

    RouterOS rejects the conditions that a label filter cannot match:
    - a prefix that is not a `/32`
    - a prefix length
    - a prefix together with a prefix set
    - a set from a registry

    Junos rejects the LDP policies while its MPLS is experimental. Each platform without L3VPNs rejects the policies of a VRF together with the L3VPN ([#222](https://github.com/takodotid/circuit/issues/222)).

- **169.** `mtu` of a pseudowire is the interface MTU that it tells the far PE (RFC 8077, section 6.4). `control_word` puts the control word in front of each frame (RFC 4385, RFC 4448, section 4.6). Without one of these keys, the default of the platform applies. On RouterOS, the default is an MTU of 1500 and no control word. This replaces "an MTU for the pseudowire" and "the control word" in the list of decision 152.

    In RFC 8077, a pseudowire stays down when its MTU is different at the two ends. Thus, if the far PE is in the project, `validate` makes sure that the `mtu` is the same at the two ends. However, RouterOS 7.24.6 kept such a pseudowire up.

    RouterOS writes them as `pw-l2mtu` and `pw-control-word` of a VPLS interface. Tests on RouterOS CHR in CI showed this with the values that each far end received. RouterOS rejects an `mtu` below 1500. RouterOS accepts an `mtu` only when the MTU of each VLAN interface on the bridge, plus its tag, is below that value. Thus VLAN interfaces stay at 1496, as in decision 152. All other platforms reject a pseudowire ([#222](https://github.com/takodotid/circuit/issues/222)).

- **170.** This replaces two of the three parts for which decision 155 had no code and no test.

    A prefix that RADIUS sends for a PPPoE subscriber (`Delegated-IPv6-Prefix`, RFC 4818) has no key. It replaces the prefix from `services.pppoe_server.prefix_delegation`. The subscriber gets the RADIUS prefix also when the project does not write `prefix_delegation`. This is the same as for an address that RADIUS sends, which replaces an address from `pool` (144).

    `interfaces.pppoe_client.prefix_delegation.prefix_length` is the prefix length that the client requests, a prefix-length hint (RFC 9915 §18.2.1, RFC 8168). It has the same name as `prefix_length` of the server. The server can give a different length, and the client accepts it. The prefix must have a /64 for each interface in the list.

    RouterOS writes `prefix-hint=::/<length>`. A test on RouterOS CHR in CI showed this. There, the hint is only in the Solicit message. When a client that has a prefix connects again, it requests the same prefix. A hint for a full prefix, and SLAAC on the session, are not available at this time ([#226](https://github.com/takodotid/circuit/issues/226)).

- **171.** The first part of IPoE is a DHCP lease that RADIUS accepts or rejects. This replaces that part of decision 155, which had no IPoE.

    `services.dhcp_server.<name>.radius` and `acct_interim_interval` have the syntax of `services.pppoe_server`. A client gets a lease only after a RADIUS server accepts it (RFC 2865). The request contains the MAC address of the client. The servers get the accounting of each lease (RFC 2866, RFC 2869).

    RouterOS sends the MAC address in capitals as `User-Name`, with an empty password. It has one RADIUS list and one interim interval for all its DHCP servers. RouterOS writes them only when all the DHCP servers have the same values, as in decision 144 for PPPoE. A test on RouterOS CHR in CI showed this. A client that RADIUS knows got a lease. A client that RADIUS does not know got no lease until the DHCP server stopped its requests to RADIUS.

    The documentation of MikroTik shows no change of authorization for a lease, thus there is no `dynamic_authorization`. These are not available at this time ([#226](https://github.com/takodotid/circuit/issues/226)):
    - a subscriber that an Option 82 circuit ID identifies
    - DHCPv6 leases that RADIUS accepts or rejects
    - session interface sets

- **172.** Queues and schedulers are part of `qos` (159). They are equivalent to the classifiers and scheduler policies of OpenConfig.

    `qos.classes` puts packets in classes by the DSCP that they go out with, after `qos.marking`. These are the behavior aggregates of RFC 2475. Each class is a list of DSCP names, and a DSCP can be in only one class. `default_class` gets each DSCP that no class contains, and is mandatory with `classes`. To put packets in a class by address or port, first set the DSCP with a marking rule.

    `qos.schedulers` have names, and a port, LAG, or VLAN interface uses one with `scheduler`. The `rate` of a scheduler is the parent of its queues (hierarchical shaping). A scheduler has one queue for each class, thus all classes have a queue. A project cannot write a scheduler together with `shaping` or `rate_limit.output` on one interface.

    There are two types of queue:
    - A strict queue is `{ class, priority: "strict", max }`. It sends before the weighted queues, and `max` is its limit (RFC 3246, section 2.10). If there is more than one strict queue, the strict queues send in turns.
    - A weighted queue is `{ class, share }`. `share` is an integer percentage of the rate that the strict queues do not use. The sum of the shares is 100.

    RouterOS marks each class in the postrouting chain of the mangle table, by the interface through which a packet goes out. It puts the class in a queue in HTB, below `global`:
    - The `rate` of the scheduler is the `max-limit` of its queue.
    - A strict queue has priority 1, and its `max` is its `limit-at` and its `max-limit`.
    - The `limit-at` of a weighted queue is its share of the remaining rate, after the `max` of the strict queues.

    HTB first gives each queue its `limit-at`, and then gives the remaining rate by priority. Thus RouterOS needs `rate`, and `max` on each strict queue. If a queue does not use its rate, HTB divides that rate equally between the weighted queues, not by their shares. Tests on RouterOS CHR in CI showed this on a port, a LAG, and a VLAN interface.

    As in decisions 145 and 159, RouterOS rejects a scheduler on a switched port, together with the fast path, and with hardware offload. Circuit does not have schedulers for Junos, FortiOS, VRP, and Raisecom ROS at this time. Drop profiles (WRED), the depth of a queue, and a marking rule that sets a class are not available at this time ([#215](https://github.com/takodotid/circuit/issues/215)).

- **173.** `routing.isis.level2_to_level1: { import_policy }` leaks level 2 routes into level 1 (RFC 5302) on a router that runs the two levels. The leak goes through a route policy, thus only the routes that the policy accepts go into level 1. It is the inter-level propagation policy of OpenConfig, `level2-to-level1/import-policy`. This replaces that part of decision 137, which had no route leaks between levels.

    The policy can match only the prefix of each route. Thus its rules match only `family`, `prefix`, `prefix_set`, and `prefix_length`, and set no value, the same as LDP label policies (168). Without the key, no level 2 route goes into level 1.

    This decision adds IS-IS on VRP. It is one process, `isis 1`, with `cost-style wide`, the NET, `is-level`, and `set-overload`. IPv6 is in the topology of IPv4 (`ipv6 enable topology standard`) or in a different topology (`topology ipv6`). The leak for each family is `import-route isis level-2 into level-1 filter-policy route-policy`. VLAN interfaces have `isis enable` with its settings.

    A CE6855 on V200R005 committed the process without an interface, and the next plan was empty. This tested the leak, the overload bit, and the two topologies there. IS-IS on a VLAN interface stays experimental. Circuit does not have IS-IS authentication and BFD for VRP.

    RouterOS 7.24 automatically leaks all level 2 routes into level 1. On RouterOS CHR in CI, a filter chain did not stop a route, thus RouterOS rejects the key. Junos and FortiOS reject it until one of their devices runs it. With this key, no platform has an IS-IS config that validates without `--experimental`. Thus no example contains the key, as in decision 160 ([#224](https://github.com/takodotid/circuit/issues/224)).

- **174.** On VRP, `qos.marking` is the MQC of Huawei. This replaces that part of decision 159, in which Circuit did not have marking for VRP. VRP writes these:
    - For each family that a rule matches, an ACL with a name, which contains the conditions of the rule.
    - For each of these ACLs, a traffic classifier of `type and`. It contains the ACL and the DSCP that the packet comes in with.
    - For each DSCP that a rule sets, a traffic behavior with `remark dscp`.
    - For each family, a traffic policy that binds the classifiers in sequence with `precedence`. There are two policies, because the switch rejected an IPv4 ACL together with an IPv6 ACL in one policy.

    Each policy applies to the traffic that the switch receives, `traffic-policy ... global inbound`. In the Huawei reference, `remark dscp` applies only inbound, and only to layer 3 traffic. That agrees with decision 159, which marks the packets that the switch routes. `remark 8021p` applies only to the traffic that the switch bridges, thus VRP rejects `pcp`. Circuit does not have a match on `in_interface` or `out_interface` there.

    Marking stays experimental. A CE6855 on V200R005 committed the ACLs, classifiers, behaviors, and policies on a port that was not in use. However, the test did not show a packet with a mark ([#215](https://github.com/takodotid/circuit/issues/215)).

- **175.** This replaces the parts that decision 153 did not include. `liveness_check: false` of an IPsec tunnel disables liveness checks: the device does not send a check to the peer. Without the key, the device continues to use its default liveness check.

    `nat_keepalive` is the number of seconds between the NAT-keepalive packets (RFC 3948 §2.3). The end behind a NAT sends these packets. Without the key, the device sets the interval.

    FortiOS writes `dpd disable` and `keepalive`. The plan removes the liveness timers before it writes `dpd disable`, because FortiOS does not show one of these settings while the other is on. The same applies to `nat_traversal: "always"`, which the plan removes before it writes `keepalive`. FortiOS accepts a keepalive of 10 to 900 seconds. It accepts no keepalive with `nat_traversal: "always"`, where 6.2.2 has no interval.

    Tests on a FG-3700D on 6.2.2 showed the two keys. The tests set the keys, changed between them and the settings that they replace, and removed them. Each plan after that was empty ([#223](https://github.com/takodotid/circuit/issues/223)).

- **176.** If one of the `addresses` of a route-based IPsec tunnel is IPv6, the tunnel also transmits IPv6 traffic. FortiOS adds a second phase 2 for IPv6, with `::/0` in the two directions. Its name is the name of the tunnel with `-v6`, the same as other FortiOS entries of one family. The tunnel interface has one IPv6 address, without a peer.

    Tests on a FG-3700D on 6.2.2 showed this. The tunnels had IPv4 ends and IPv6 ends. The tests added the address, moved it between tunnels, and removed it. Each plan after that was empty.

    The `mtu` of a tunnel is not available at this time, because the tunnel interface on 6.2.2 does not accept `mtu-override` or `mtu`. A match on the name in the certificate of the peer is also not available until there is an IKE peer for a test. FortiOS 6.2.2 matches only the subject of a certificate, and by default it matches a part of the subject. Its IKE daemon cannot negotiate a tunnel with the same device ([#223](https://github.com/takodotid/circuit/issues/223)).

- **177.** This replaces the outer tag 0x8100 of decision 136, and its statement that there is no QinQ VLAN interface. It also replaces the last paragraph of decision 161.

    The `tpid` of a port or LAG is the `tpid` of an OpenConfig interface: the TPID of the VLAN tags that it sends and accepts. It is `0x88a8`, the service tag of IEEE 802.1ad, or `0x8100` of 802.1Q. Without the key, the TPID is `0x8100`. The device processes a frame with a different TPID as an untagged frame. `validate` makes sure that the TPID is the same at the two ends of a link, but not if one end is a QinQ port.

    `inner_vlan_id` of a VLAN interface is `inner-vlan-id` of OpenConfig. The interface receives the frames of its `vlan` that have an inner tag with that ID. Thus `vlan` is the outer tag, and the inner tag is 0x8100. A VLAN interface with this key can be on a QinQ VLAN, but a VLAN interface without the key cannot.

    RouterOS switches all ports on one bridge, and the `ether-type` of the bridge is one TPID for all of them. Thus `tpid: "0x88a8"` must be on all switched ports and LAGs, or on none of them. A test on a CHR used a VLAN interface with `use-service-tag` as a bridge port, to give one port a different TPID. That VLAN interface transmitted no traffic.

    On a 0x88a8 bridge, each VLAN interface has `use-service-tag`. An inner VLAN interface is a VLAN interface on the interface of its outer VLAN. That is the interface without an inner tag, or one with the name of the VLAN. Tests on RouterOS CHR in CI showed the two keys. Traffic went through only while the two tags matched, and the plan was empty after each change and each removal.

    RouterOS rejects these settings on a 0x88a8 bridge, because there was no test of them:
    - DHCP snooping and RA guard
    - `stp: false`
    - `ethertypes`
    - hardware ACLs
    - pseudowires

    RouterOS also rejects a specified MAC address on an inner VLAN interface. A QFX5100 on Junos 21.4 cannot set a TPID. The Juniper documentation lists this setting from 22.4R1. Junos rejects `inner_vlan_id`. VRP, Raisecom ROS, and FortiOS reject the two keys, because Circuit does not have them there at this time ([#305](https://github.com/takodotid/circuit/issues/305)).

- **178.** This replaces decision 167, and "a specified cost is not available at this time" in decision 166.

    `virtual_links` of the backbone connects a border router that has no link into the backbone (RFC 2328, section 15). Each virtual link is `{ transit_area_id, router_id }` with the names of RFC 9129. These are the area that the link goes through, and the router ID of the far border router. A virtual link applies to each OSPF version that the device runs.

    `validate` checks these conditions:
    - The virtual link is in the backbone of a border router with `routing.router_id`.
    - The virtual link goes through a normal area in which the device has interfaces.
    - The virtual link goes to the ID of a different router.
    - If that router is in the project, it has a virtual link back.

    The `cost` of a range is the metric of its summary (RFC 9129), 0 to 16777214. It replaces the largest cost in the range (RFC 2328, section 12.4.3). It is only for `advertise: true`.

    RouterOS writes a virtual link as a `/routing ospf interface` of `type=virtual-link`. It rejects a virtual link on a device that runs OSPF for the two families, because RouterOS 7.24 then runs no virtual link. Tests on RouterOS CHR in CI showed the virtual link and the cost. Junos, FortiOS, VRP, and Raisecom ROS reject the two keys until one of their devices runs them ([#224](https://github.com/takodotid/circuit/issues/224)).

- **179.** NAT64 (RFC 6146) is a source NAT rule, `then: "nat64"`, thus it is in the same sequence as the other NAT rules. Its `if.dst` is the NAT64 prefix (Pref64::/n of RFC 6052). The project always writes the prefix, also the well-known `64:ff9b::/96`, because Circuit does not add values.

    The traffic goes out from `to_address`, one IPv4 address, or from a dynamic `to_pool` (158), the IPv4 address pool of RFC 6146. A deterministic pool is only for `snat`.

    DNS64 (RFC 6147) is `services.dns64: { prefix }`. It answers the same as `dns_server`, and it needs `dns_server`. If a name has a real AAAA record, DNS64 answers with that record, as in RFC 6147 §5.1.1. `validate` makes sure that the length of each prefix is a length from RFC 6052, and that bits 64 to 71 are zero.

    FortiOS writes `system nat64` and a NAT64 policy for each rule, with `always-synthesize-aaaa-record disable` for DNS64. It has these limits:
    - It accepts only a /96, only one prefix for NAT64 and DNS64, and no protocol or port.
    - FortiOS filters NAT64 traffic only in its NAT64 policy, thus that policy also accepts the traffic. If the forward chain has rules, `validate` shows a warning.
    - When NAT64 is on, the DNS server of FortiOS always uses DNS64. Thus FortiOS rejects `dns_server` together with a `nat64` rule when there is no `dns64`.

    A FG-3700D on 6.2.2 accepted all these settings in a test VDOM, and each plan after that was empty. No traffic went through NAT64. Thus NAT64 and DNS64 are experimental, and no example contains them (160).

    RouterOS has no NAT64 or DNS64, and rejects them. Junos, VRP, and Raisecom ROS continue to reject NAT, and they reject DNS64 and `dns_server` ([#227](https://github.com/takodotid/circuit/issues/227)).

- **180.** IS-IS authentication writes its `algorithm`, with the names of the OpenConfig key chains. The algorithm is `hmac-md5` (RFC 5304), which decision 140 uses, or HMAC-SHA (RFC 5310): `hmac-sha-1`, `hmac-sha-256`, `hmac-sha-384`, or `hmac-sha-512`. With HMAC-SHA, the project also writes the `key_id` that the packets contain, 0 to 65535.

    Circuit does not add values. Thus `{ key }`, the syntax of decision 140, becomes `{ algorithm: "hmac-md5", key }`. No release had IS-IS.

    Junos signs a level with HMAC-SHA-1 from a key chain, `circuit-isis-l1-keys` or `circuit-isis-l2-keys`. It uses `isis-enhanced` for the packets of RFC 5310, and key IDs 0 to 63. Junos 21.4 has no HMAC-SHA2, which Juniper adds in 24.2R1. FortiOS 6.2 signs IS-IS only with MD5, and Circuit has no IS-IS authentication for VRP. Thus the two platforms reject HMAC-SHA.

    Junos leaks level 2 routes into level 1 (173) through an IS-IS export policy, `circuit-isis-level2-to-level1`. The policy has `from level 2`, `to level 1`, and the policy of the leak as a subroutine, the same as the example from Juniper. HMAC-SHA-1 and the leak are experimental on Junos. The only test was `commit check` on a QFX5100, the same as for multi-topology (160). Thus `key_id` is in no example, as in decision 160.

    On RouterOS, `validate` shows a warning about a router on the two levels. RouterOS 7.24 automatically leaks all level 2 routes into level 1, and sends no default route into level 1 (173) ([#224](https://github.com/takodotid/circuit/issues/224)).

- **181.** This replaces the match on the certificate of the peer that decisions 153 and 176 did not include. A tunnel with certificates accepts `remote_identity`, an IKEv2 identity (RFC 7296, section 3.5). It contains one of `distinguished_name`, `fqdn`, `email`, or `address`. Without the key, the device accepts all certificates that the CA signed.

    The device compares each type of identity with the certificate field from RFC 4945:
    - `distinguished_name` is the subject. Each attribute that the project writes must have the same value.
    - The other types are a `dNSName`, `rfc822Name`, or `iPAddress` in the subject alternative names.

    On FortiOS 6.2, a `user peer` with the name of the tunnel contains the subject. With `subject-match value` of the VDOM, the full value must match. The default, `substring`, accepts `CN=branch-10` for `CN=branch-1`. A `user peer` does not check subject alternative names, thus FortiOS rejects the other three types.

    The key is experimental on FortiOS. A test on a FG-3700D on 6.2.2 set, changed, and removed it in a test VDOM, and each plan after that was empty. However, no IKE peer sent a certificate. Platforms that reject IPsec tunnels also reject this key ([#223](https://github.com/takodotid/circuit/issues/223)).

- **182.** `port_set_timeout` of a dynamic pool is `port-set-timeout` of RFC 8512. It is the number of seconds that a subscriber keeps a block that has no connections. During that time, new connections of the subscriber go out from the same address and ports, without a new line in the log. Without the key, the device keeps a block for its default time.

    FortiOS writes the `pba-timeout` of the pool. FortiOS 6.2.2 accepts 3 to 300 seconds, and does not show the value at its default, 30. A test on a FG-3700D on 6.2.2, in a test VDOM, showed this. The test set the value, changed it, set it to the default, and removed it. Each plan after that was empty.

    FortiOS 6.2.2 has no interim log while a subscriber holds a block, thus Circuit does not have one. RouterOS does not allocate blocks, and rejects the key ([#227](https://github.com/takodotid/circuit/issues/227)).

- **183.** `routing.mpls.ldp.targets` contains the LSR IDs of LDP routers with which the device holds a targeted session (RFC 5036, section 2.4.2). An example is a PE that is not a neighbor on a link. The name is from the targeted `targets` of OpenConfig. This replaces that part of decision 146, which had no targeted LDP.

    Labels come through the session, the same as through the session of a link. A pseudowire starts a session to its peer automatically, thus it does not need a target.

    RFC 5036 lets a router ignore targeted hellos, and RouterOS answers only a router that is also its target. Thus, if the far router is in the project, `validate` makes sure that it has a target back. OpenConfig has `hello-accept`, which accepts targeted hellos from all routers. Circuit has no such setting, because RouterOS has none.

    RouterOS writes each target as a static `/mpls ldp neighbor` with `send-targeted=yes`. Tests on RouterOS CHR in CI showed this. Two PEs held a session through a P router. When a target was also a neighbor on a link, its session replaced the session that LDP found on that link. Junos rejects targets while its MPLS is experimental. FortiOS, VRP, and Raisecom ROS reject MPLS ([#222](https://github.com/takodotid/circuit/issues/222)).

- **184.** `routing.mpls.ldp.neighbors` contains label policies for some LDP neighbors. The key of each neighbor is its LSR ID, the same as in the LDP `neighbors` of OpenConfig. Each neighbor has `import_policy` and `export_policy`, as in decision 168. This replaces the sentence of decision 168 about label policies for each neighbor.

    The policy of a neighbor replaces the policy of the device only for the labels of that neighbor. This is the same as the policy of a BGP neighbor. Junos writes such a policy as a term with `from neighbor` or `to neighbor`. A route policy in Circuit has this match for no other function. Thus, in Circuit, each neighbor contains the name of its policy.

    RouterOS writes the policy of a neighbor as label filters with `neighbor=<LSR ID>`. These filters come before the filters of the device, because RouterOS uses the first filter that contains the prefix of a label. RouterOS rejects the same conditions as in decision 168. Tests on RouterOS CHR in CI showed this on the session of a link and on a targeted session. Junos rejects the key while its MPLS is experimental ([#222](https://github.com/takodotid/circuit/issues/222)).

- **186.** RADIUS accepts or rejects DHCPv6 leases, which decision 171 did not include. `services.dhcpv6_server.<name>.radius` and `acct_interim_interval` have the syntax of `dhcp_server`.

    A client gets a lease only after a RADIUS server accepts it (RFC 2865). The request contains the MAC address in the DUID of the client. The servers get the accounting of each lease (RFC 2866, RFC 2869). A prefix that RADIUS sends (`Delegated-IPv6-Prefix`, RFC 4818) replaces a prefix from `prefix_delegation`, as in decision 170 for PPPoE.

    RouterOS sends its requests to the RADIUS servers of `service=dhcp`, and uses the interval of `/ip dhcp-server config`, also for DHCPv6. Thus its DHCP and DHCPv6 servers with RADIUS use one list and one interval. RouterOS writes them only when all these servers have the same values.

    A test on RouterOS CHR in CI showed this for delegated prefixes. A client that RADIUS knows got a prefix. A client that RADIUS does not know got no prefix until the DHCPv6 server stopped its requests to RADIUS. RouterOS sends requests to RADIUS only for delegated prefixes, and it gave no address while it sent these requests. Thus RouterOS rejects `radius` together with `pool`.

    A subscriber that its Option 82 circuit ID (RFC 3046) identifies has no key on the server. RouterOS sends the circuit ID and the remote ID to RADIUS as the attributes of RFC 4679. Thus RADIUS can identify a home by its line. A test on RouterOS CHR in CI, behind a RouterOS relay, showed these attributes. No test showed a lease that a client got with them.

    The language does not have a server for requests from a relay, or a relay that adds Option 82. A CHR bridge with DHCP snooping discarded the offers. RouterOS answers a change of authorization or a disconnect for a lease with a NAK. Thus DHCP servers continue to have no `dynamic_authorization`, as in decision 171 ([#226](https://github.com/takodotid/circuit/issues/226)).

- **187.** This is SLAAC on a PPPoE session, which decision 170 did not include. `services.pppoe_server.<name>.slaac: { pool }` gives each session a /64 of `pool`, and announces it in router advertisements on the session. Thus the router of the subscriber makes its address there (RFC 4861, RFC 4862).

    If RADIUS sends a /64 for a subscriber (`Framed-IPv6-Prefix`, RFC 3162), the subscriber gets that /64. The subscriber gets it with or without the key. Decision 170 has the same rule for a delegated prefix.

    With `interfaces.pppoe_client.<name>.slaac: true`, the client makes that address and uses the default route from the advertisements, the same as a host. A change to one of the two keys applies to a session when the session starts again.

    RouterOS gives the pool the name `<server>-slaac`. It keeps its default ND entry on together with a PPPoE server, because only that entry announces the /64 of a session. It accepts advertisements on the interfaces of a list, `slaac`, with `accept-router-advertisements=yes`.

    `interfaces.pppoe_client.<name>.vrf` puts a session in a VRF, with the same syntax as other interfaces. Decision 155 did not include this key. A route through the session must be in that VRF. An interface that gets a /64 of its delegated prefix must also be in that VRF. If not, `validate` tells the user to write the VRF.

    RouterOS writes the gateway of such a route as `<client>@<vrf>`, because a gateway without the VRF does not become active. It rejects a VRF without an interface. Tests on RouterOS CHR in CI showed all of this ([#226](https://github.com/takodotid/circuit/issues/226)).

- **188.** These are session interface sets, which decisions 144 to 171 did not include. `services.pppoe_server.<name>.interface_set` gives the name of a set of `firewall.interface_sets`. The interface of each session is in the set while the session is up. Thus one rule with `in_interface_set` or `out_interface_set` matches all subscribers.

    The set can also contain interfaces from the project, or none. Such a set stays a set in the model, because the interface of a session has no name until the session starts. Circuit continues to replace all other sets with their interfaces (decision 7).

    RouterOS makes the set an interface list, and fills it from the `interface-list` of the PPP profile. It matches the list with `in-interface-list` and `out-interface-list`. A set cannot have the name of a list that RouterOS has or that Circuit writes. An IPoE lease has no interface, thus only PPPoE sessions can be in a set. Tests on RouterOS CHR in CI showed this ([#226](https://github.com/takodotid/circuit/issues/226)).

- **189.** On RouterOS, a static route in a VRF has its gateway in the syntax `<gateway>@<vrf>`. The syntax is the same for an interface and for a next hop. Thus the rule of decision 187 for the route of a PPPoE client applies to all routes in a VRF.

    Without this syntax, RouterOS 7.24.6 resolves the gateway in the main routing table. On RouterOS CHR in CI, no such route became active. The test had routes through a port, a VLAN interface, GRE, and WireGuard, and to IPv4 and IPv6 next hops.

    With this syntax, RouterOS resolves the gateway of a route in the VRF of the route, as the other platforms do. To leak routes, use `vrf_imports` ([#362](https://github.com/takodotid/circuit/issues/362)).

- **190.** This adds two functions that decision 186 did not include ([#360](https://github.com/takodotid/circuit/issues/360)). One is a DHCP server for the clients of a relay. The other is a relay that adds Option 82.

    `services.dhcp_server.<name>.relay` is the address of the relay agent of the clients. Each request that the relay forwards contains this address as its `giaddr` (RFC 2131). The server then replies only to the requests of that relay, which come in on `interface`. `network` is the network of the clients behind the relay.

    `services.dhcp_relay.<name>.relay_agent_information: true` adds the Relay Agent Information option of RFC 3046, Option 82. The relay adds it to each request that it forwards to an IPv4 server. The platform selects the contents of the Agent Circuit ID and of the Agent Remote ID.

    RouterOS writes `relay` on the server and `add-relay-info=yes` on the relay. Its circuit ID is the MAC address of the interface of the relay. Its remote ID is the MAC address of the client. RouterOS creates an IPv4 relay in the disabled state, thus Circuit writes `disabled=no`. Before this decision, a relay that Circuit wrote did not forward requests.

    The test was on RouterOS CHR in CI. A server that uses RADIUS gave a lease to a client behind a relay on a different CHR. The server gave the lease only after the relay added Option 82. RADIUS identified the client only from its circuit ID. After each change and each removal, the plan was empty.

    Junos (`relay-option-82 circuit-id`) and FortiOS (`dhcp-relay-agent-option`) add Option 82 as experimental, from their references. FortiOS 6.2 does not have a setting for the clients of a relay. Circuit does not build `relay` for Junos, VRP, and Raisecom ROS. VRP and Raisecom ROS reject Option 82.

- **191.** This is a PPPoE client on FortiOS ([#361](https://github.com/takodotid/circuit/issues/361)). `interfaces.pppoe_client.<name>` is an entry of `system pppoe-interface` in root, above its port, LAG, or VLAN interface. The entry creates an interface with the name of the client, `mode pppoe`, and `type tunnel`. Thus a route, a policy, or a NAT rule uses the name of the client, as on RouterOS.

    The alternative is `set mode pppoe` on the port. It does not give a name to the session, and it lets each port have only one session.

    The interface does not get a default route from the server (`defaultgw disable`). For a default route, the project writes a static route through the interface. `slaac` is `ipv6 enable` on the entry and `autoconf` on the interface.

    Circuit rejects these settings:
    - `mtu`: the interface does not have a setting for it.
    - An IPv6 static route through a client: FortiOS 6.2 rejects it.
    - `prefix_delegation`: FortiOS gives an interface a /64 of a delegated prefix only by the position of the /64 in the prefix (`ip6-subnet`). The config does not write this position.

    A test applied the client, read it back, changed it, and removed it on tako-fwl-01 (FG-3700D, 6.2.2), in a dedicated VDOM. No session started, because 6.2 does not have a PPPoE server and no other server was available. Thus the client is experimental.

- **192.** A PPPoE client can send a hint for a full prefix ([#361](https://github.com/takodotid/circuit/issues/361)). This replaces the part of decision 170 that did not include this hint.

    `interfaces.pppoe_client.<name>.prefix_delegation.prefix` is the prefix that the client requests, with its length, such as `2001:db8:100:a500::/56`. It is a prefix hint (RFC 9915 §18.2.1). The hint contains the length, thus it replaces `prefix_length`, and `validate` rejects the two keys together. The server can give this prefix or a different prefix. The client accepts the prefix that it gets.

    RouterOS writes `prefix-hint=<prefix>` in the format of RFC 5952, because the export prints that format. A RouterOS PPPoE server gave the /56 of the hint from its pool while that /56 was free. For a hint that was not in the pool, it gave its first /56.

    A hint is only in a Solicit message, and the server keeps a binding after a Release. Thus a changed hint has an effect only when the client sends a new request and the server has no binding. One method is to disable the DHCPv6 client of the interface while the session starts again. Circuit changes the hint without a replacement and does not restart the client. Tests on RouterOS CHR in CI showed this.

- **193.** This adds the depth of a queue and RED, which decision 172 did not include ([#215](https://github.com/takodotid/circuit/issues/215)).

    A queue of a scheduler accepts `depth_packets`, the maximum number of packets in the queue. This is `max-queue-depth-packets` in OpenConfig. A full queue discards new packets (tail drop). Without `depth_packets`, the queue keeps the depth of the platform.

    `red` discards random packets before the queue is full (RFC 2309, RFC 7567), with the names of `red` in OpenConfig. These names are `min_threshold_percent` and `max_threshold_percent`. Each is an integer percentage of `depth_packets`, thus `red` needs `depth_packets`. OpenConfig writes these thresholds in queue management profiles with names. Circuit writes them on the queue, because a `literal` can share them.

    Circuit does not build these functions:
    - `wred` of OpenConfig. It adds a drop probability and a weight, which RouterOS cannot set.
    - WRED by drop precedence (RFC 2597). RouterOS has one queue type for each queue. With a queue for each drop precedence, the packets of one flow can go out in a different sequence. RFC 2597, section 2, does not let a device do this.

    RouterOS writes a queue type for each queue that has a depth. The queue type has the name of the queue tree leaf. It is `pfifo` with `pfifo-limit`, or `red`.

    RED on RouterOS counts bytes, and it multiplies each threshold by `red-avg-packet`. Thus Circuit writes 1500 there, the maximum in an Ethernet frame. Circuit rounds each threshold down to an integer number of packets. On RouterOS, `red-burst` must be equal to or more than the minimum threshold. Circuit adds two times the minimum threshold to the maximum threshold, and divides the sum by 3. The `tc-red` manual of Linux recommends this value.

    The test was on RouterOS CHR in CI, with UDP at two times the rate. Without a depth, a queue contained 10 packets. With `depth_packets: 100`, it contained 100 packets. With RED at 20 and 50 percent of 100, it contained approximately 50 packets, and it discarded packets while 50 percent of it was empty. After each change and each removal, the plan was empty.

    Junos, FortiOS, VRP, and Raisecom ROS reject these keys, because they reject schedulers.

- **318.** Without `scheduler`, a port, a LAG, or a VLAN interface keeps the queues of its platform. The owner made this decision. Before this decision, the documentation of the language told the user that the interface had one queue, first in first out.

    An EOS port has 8 queues, and each queue has strict priority above the queues below it. The full switch has one map of classes to queues. Thus Circuit cannot configure one queue there. The platforms page shows the queues that each platform keeps.

- **194.** This is a marking rule that sets a class, which decision 172 did not include ([#215](https://github.com/takodotid/circuit/issues/215)).

    The `then` of a marking rule accepts `class`, a class of `qos.classes`. This is equivalent to the `target-group` of a classifier term in OpenConfig. The packet goes into the queue of that class on this device, with all values of its DSCP. The packet keeps its DSCP unless `then` writes one, thus the next device classifies it by its DSCP. `then` contains one or more of `dscp`, `pcp`, and `class`.

    RouterOS gives the packet a packet mark with the name of the class in the forward chain. Each interface with a scheduler has a postrouting chain. That chain puts a packet with the mark into its queue before it examines the DSCP.

    The test was on RouterOS CHR in CI. IPv4 and IPv6 pings went into the queue of the class and kept DSCP 0. VRP rejects `class`, because it does not build schedulers. Junos, FortiOS, and Raisecom ROS reject marking.

- **195.** This is a rate for each customer ([#366](https://github.com/takodotid/circuit/issues/366)). `rate_limit.per_prefix` gives a rate to each prefix behind the interface, such as `{ ipv4: 32, ipv6: 64, input: "5M", output: "20M" }`. A project can write it with or without the rate of the full interface (decision 145).

    The device counts the traffic that comes in by its source, and the traffic that goes out by its destination. This is because a user writes a limit for each customer on the interface to the customers. The project must write the two prefix lengths, because Circuit does not add a length for a family. The rates do not have a burst, because PCQ on RouterOS has no bucket.

    RouterOS writes a PCQ queue type for each direction, by source or destination address, with `pcq-rate` and a mask for each family. The `/queue simple` entry of decision 145 uses them as its queues.

    The test was on RouterOS CHR in CI. Two IPv4 addresses got 100k each. Two IPv6 addresses in one /64 shared 100k, while a different /64 had its 100k, in each direction. With a mask of 24, the addresses shared one rate. With a rate of 150k for the interface, the sum for the two addresses was 150k. After each change and each removal, the plan was empty.

    Junos, FortiOS, VRP, and Raisecom ROS do not build it.

    Circuit does not build policing with two rates, the two-rate three-color marker of RFC 2698. RouterOS does not have it, and no other platform builds it at this time. The queues of RouterOS shape with HTB. In a test, one `/queue simple` entry without other queues had a `limit-at` of 100k and a `max-limit` of 300k. It forwarded 300k of 600k. It held a small number of packets and discarded the remaining packets.

    Thus the lower rate has no effect without other queues, and the traffic between the two rates does not get a mark. The `limit` matcher of its firewall polices one rate with one burst.

- **196.** This adds classes by PCP ([#366](https://github.com/takodotid/circuit/issues/366)) to the classes by DSCP of decision 172. A class lists `dscp`, `pcp`, or the two. The PCPs of a class are the PCPs of the VLAN tag that a packet comes in with (IEEE 802.1Q). This is the same as on a switch that trusts PCP. A packet that comes in without a tag has PCP 0, the default priority of its port.

    A packet goes into the first class that applies, in this sequence:
    - The class that a marking rule gives to the packet (decision 194).
    - The class that lists the DSCP that the packet goes out with.
    - The class that lists the PCP that the packet came in with.

    Thus a DSCP comes before a PCP, as in the switch chip of RouterOS when the chip trusts the two marks. `default_class` gets all other packets. Thus, if it lists values, they are only for the reader. The `pcp` of a marking rule changes the PCP that a packet goes out with, not its class.

    RouterOS marks each PCP by `ingress-priority` in the postrouting chain of each interface with a scheduler, after the DSCPs. The test was on RouterOS CHR in CI. Pings through a VLAN with PCP 5 went into the queue of their class in IPv4 and IPv6. A DSCP that a class lists had precedence. After each change and each removal, the plan was empty. Junos, FortiOS, VRP, and Raisecom ROS do not build classes at this time.

    There is no key for the trust of each port. Such a key sets if a port keeps the DSCP or the PCP that a packet comes in with. A routed packet keeps its DSCP unless a marking rule changes it. Thus a marking rule with `in_interface` can overwrite the value from a port. The router removes the VLAN tag of the packet. RouterOS sends the packet with PCP 0, or with the `pcp` of a marking rule.

    A RouterOS bridge did not change the PCP and the DSCP of a tagged frame. RouterOS has trust settings only in the switch chip of some CRS3xx, CRS5xx, CCR2116, and CCR2216 models. These settings are `trust-l2` and `trust-l3` of `/interface ethernet switch qos port`, from version 7.15. A CHR does not have a switch chip, thus CI cannot test these settings. As a result, Circuit does not build them.

- **197.** `routing.mpls.ldp.address_families` lists the families that get labels from LDP, as `address-families` of LDP in OpenConfig does. The value `ipv4` is for IPv4 routes, and `ipv6` adds IPv6 routes (RFC 7552). Without the key, the value is `ipv4`, as before. `ipv4` is always in the list, because the LSR ID, the targets, and the pseudowires are IPv4 ([#356](https://github.com/takodotid/circuit/issues/356)).

    LDP for IPv6 cannot use the LSR ID as the source of its sessions. Thus `routing.mpls.ldp.ipv6_transport_address` is that source, the IPv6 `transport-address` of RFC 9070. RFC 9070 also has no default for it. Circuit does not get the address from a loopback automatically, because Circuit does not add a value. `validate` makes sure that the address is on a loopback in the main routing table, and that OSPFv3 or IS-IS announces that loopback.

    The label policies of LDP apply equally to IPv6 labels and to IPv4 labels. If a neighbor runs the two families, one session transmits the labels of the two families. The session runs through IPv6, as RFC 7552 prefers. With `prefer_ipv4_transport: true`, it runs through IPv4 (`prefer-ipv4` in RFC 9070).

    RouterOS writes `afi=ip,ipv6`, the two addresses in `transport-addresses`, and `preferred-afi=ip` for the preference. It writes the IPv6 prefixes of a policy as label filters, together with the IPv4 filters. The last filter of each family rejects all other prefixes. When RouterOS preferred IPv6, a targeted session and a pseudowire to an LSR ID stayed down. Thus RouterOS rejects targets and pseudowires with LDP for IPv6, unless the config has the preference.

    The test was on RouterOS CHR in CI. IPv6 routes got labels, also through a link that had only link-local addresses. Labels forwarded the traffic between IPv6 loopbacks. The policies had the correct effect, and a targeted session ran through IPv4. A change in each direction had an effect while LDP was active.

    Junos rejects the keys while its MPLS is experimental. FortiOS, VRP, and Raisecom ROS reject MPLS.

- **198.** RouterOS transmits `vpnv6` (RFC 4659) on a session between the IPv6 loopbacks of the PEs, from `routing.mpls.ldp.ipv6_transport_address`. This replaces the part of decision 151 in which RouterOS rejects `vpnv6` ([#356](https://github.com/takodotid/circuit/issues/356)).

    The next hop of the routes is then the IPv6 loopback of the remote PE. LDP for IPv6 (decision 197) gives a label to that loopback, as in RFC 4659, section 3.2.1.1. `validate` makes sure that a VPN session to an IPv6 address starts from the IPv6 transport address. It also makes sure that `ipv6` is in the families of LDP.

    On a session to an IPv4 address, RouterOS 7.24 sends an IPv4-mapped next hop, and the routes stay unreachable. Thus RouterOS continues to reject `vpnv6` there. It also rejects `vpnv4` to an IPv6 address, for which Circuit has no test.

    In the lab before this decision, the routers did not forward the IPv4 and IPv6 traffic between the VRFs. The cause was a VPN entry with one label for the VRF (`per-vrf`). This entry discarded the two families when the VRF had the two families from the start. Thus RouterOS gives a different label to each prefix of a VRF in an L3VPN (`per-prefix`). With these labels, the traffic of the two families went through.

    The test was on RouterOS CHR in CI. Each VRF got the IPv4 and IPv6 routes of the other VRF with a label. Pings between the VRFs were successful in the two families and in the two directions.

- **199.** This adds a VPLS for which BGP finds the PEs ([#355](https://github.com/takodotid/circuit/issues/355)). It replaces the part of decision 152 that did not include a VPLS with BGP signaling.

    The VLAN is the VPLS. This is the same as with LDP, where two or more pseudowires in one VLAN make one VPLS (decision 152). OpenConfig also puts the route distinguisher on its network instance. Thus the `vpls` of a VLAN contains `route_distinguisher` and `route_targets: { import, export }`, the names of the VRF of an L3VPN (decision 151).

    The config selects the protocol that signals the pseudowires:
    - With `site_id`, BGP also signals the pseudowires (RFC 4761). This is `site-id` in OpenConfig, the VE ID.
    - With `vpls_id`, the VPLS-id of RFC 4762, BGP only finds the PEs. LDP then signals the pseudowires with the Generalized PWid FEC (RFC 6074). The PEs of other vendors can need this type.

    One BGP family transmits the routes of the two types: `l2vpn-vpls`, which is `L2VPN_VPLS` in OpenConfig (AFI 25, SAFI 65). It is on an iBGP session from the LSR ID, as `vpnv4` is. The device creates a pseudowire to each PE that has a route with an import target. The pseudowire is an untagged port of the VLAN, in raw mode, in the split-horizon group of the pseudowires.

    `validate` checks these conditions:
    - The values have the syntax of RFC 4364.
    - Each VRF or VPLS of the device has a different route distinguisher.
    - A site ID is from 1 to 65535.
    - The PEs of one VPLS have different site IDs, or they have one VPLS-id.

    Circuit does not build these functions at this time:
    - Multihoming with one site ID at two PEs (RFC 4761, section 3.5).
    - An MTU or a control word for the pseudowires of such a VPLS.

    RouterOS writes a `/routing bgp vpls` entry with the name of the VLAN, and `cisco-id=<LSR ID>&<VPLS-id>` for `vpls_id`. It writes `l2vpn,l2vpn-cisco` in the `afi` of the connection, and its chains accept these routes by their `afi`. It rejects a pseudowire that the config writes in such a VLAN, because that pseudowire is in the same split-horizon group.

    The test was on RouterOS CHR in CI. Three routers had two VLANs, one of each type, and connected to each other in the two VLANs. The test changed a site ID, a route distinguisher, and a target without a replacement. The test then did the same through a route reflector.

    Junos rejects it while its MPLS is experimental. FortiOS does not have MPLS. Circuit does not build it for VRP and Raisecom ROS.

- **200.** A pseudowire is a member of its VLANs, the same as a port ([#355](https://github.com/takodotid/circuit/issues/355)). This replaces the part of decision 152 that did not include a pseudowire with `qinq_vlan` or tagged VLANs. A pseudowire has one of `access_vlan`, `trunk_vlans`, and `qinq_vlan`, and each is the same as on a port.

    RFC 4448, section 4.4.1, calls a tag "service-delimiting" when the equipment of the provider added it. The bridge of a trunk adds such a tag. A pseudowire that sends the tag is in tagged mode, PW type 4. A pseudowire that does not send it is in raw mode, PW type 5. Thus the type of the port sets the mode, and Circuit has no key for the PW type.

    `trunk_vlans` is tagged mode, while `access_vlan` and `qinq_vlan` are raw mode. A QinQ pseudowire contains the tags of the customer. Each frame of a tagged pseudowire has a tag, thus the pseudowire has no native VLAN.

    Circuit does not rewrite a tag. Thus, if the remote PE is in the project, `validate` checks the pseudowire back from that PE, as in RFC 4448, section 3. That pseudowire must transmit the same VLAN IDs with tags, or the two pseudowires must transmit untagged frames. A VLAN of a trunk cannot be a secondary VLAN of a private VLAN. A QinQ VLAN cannot be a private VLAN. These two rules are the same on a port.

    RouterOS writes `pw-type=tagged-ethernet` and a bridge port that accepts only tagged frames, or a QinQ bridge port with `tag-stacking`. Its `pw-type` does not change a frame. RouterOS rejects these configs:
    - QinQ together with DHCP snooping or RA guard, as on a port.
    - An inner VLAN interface for which Circuit adds the outer VLAN interface. With a pseudowire, RouterOS decreases the MTU of that outer interface.
    - A pseudowire on an 802.1ad bridge, as before, because there is no test of it.

    The test was on RouterOS CHR in CI. Two VLANs and a QinQ VLAN went through one tagged pseudowire, each into its VLAN with its tags. A tagged VLAN of a customer went through a QinQ pseudowire. A change between the three keys did not replace the pseudowire. All other platforms reject a pseudowire.

- **201.** EVPN through VXLAN (RFC 7432, RFC 8365) is a VXLAN with `evpn` and `access_vlan` ([#357](https://github.com/takodotid/circuit/issues/357)). It is a segment that is a port of a VLAN, as a pseudowire is (decision 152), and it has no `remote_address`. BGP finds the remote VTEPs from their type 3 routes. It finds the MAC addresses behind them from type 2 routes.

    `evpn` contains `route_distinguisher` and `route_targets: { import, export }`. These are the names of the EVPN instance of OpenConfig, in the syntax of decision 151, and Circuit does not add a value. Each segment is a different EVPN instance, the VLAN-based service of RFC 7432. There is no key for `evi` of OpenConfig. No platform here accepts an EVI number, and the name of the segment is the name of the instance.

    A BGP neighbor transmits the routes with `l2vpn-evpn` in `address_families` (AFI 25, SAFI 70). Route targets select these routes, thus the policies of the neighbor apply only to `ipv4` and `ipv6` routes.

    `validate` checks these conditions:
    - Each segment has a VNI from 1 to 16777215 and a VLAN, which no other segment has.
    - All segments have one `local_address` of the device.
    - The values have the syntax of decision 151.
    - Each segment and each VRF has a different route distinguisher.
    - A session that transmits the routes is iBGP, in the main routing table, from that `local_address`. Circuit does not build eBGP EVPN at this time.

    RouterOS writes a VXLAN interface on the bridge with `bridge-pvid` and `learning=no`. It writes a `/routing bgp evpn` entry for each segment. To change that entry, the plan replaces it.

    The test was on RouterOS CHR in CI. Three VTEPs found each other and learned the MAC addresses of two hosts, thus the hosts connected to each other. The hosts connected again after a change. RouterOS rejects these configs:
    - Two segments with one route target.
    - `l2vpn-evpn` together with a different family on one session, and a prefix limit on that session.
    - An IPv6 VTEP, a private VLAN, and an 802.1ad bridge.

- **202.** Decision 201 does not include these functions of EVPN, because RouterOS 7.24 does not have them:
    - EVPN through MPLS, and EVPN-VPWS (RFC 8214).
    - Multihoming with Ethernet segments (type 1 and type 4 routes).
    - IP prefixes in EVPN (type 5 routes, RFC 9136), and the symmetrical routing between segments that they make possible.
    - Type 2 routes with an IP address together with the MAC address.

    EVPN on RouterOS runs only through VXLAN. RouterOS does not put the type 5 routes that it receives into a table. It sends type 2 routes with only a MAC address. A router between two segments is a VLAN interface in each segment, as on each LAN.

    Junos and VRP reject EVPN, because Circuit does not build it at this time. Juniper has documentation of EVPN-VXLAN on a QFX5100, and Huawei has it for CloudEngine switches. However, there was no test of it on a switch here. FortiOS rejects it, because Circuit does not build it at this time. Circuit builds no VXLAN and no BGP for Raisecom ROS.

- **203.** This adds a policy-based IPsec tunnel (RFC 4301), which decisions 148 and 153 did not include ([#359](https://github.com/takodotid/circuit/issues/359)). It is `firewall.ipsec.<name>`. It has no interface, thus it is not in `interfaces`, where decision 148 put the route-based tunnel. RFC 4301 compares its security policy database to the packet filters of a firewall. The firewall group sets which packets go through and how the device rewrites them.

    The tunnel is the same as a route-based tunnel, but it has `traffic_selectors` and no interface. This is a list of `{ local_prefix, remote_prefix }`, the names of RFC 9061. Each selector is the traffic between two prefixes of one family, in the two directions (RFC 7296 §2.9).

    The tunnel accepts these keys:
    - `ike` and `esp`.
    - `pre_shared_key`, or `certificate` with `ca_certificate`.
    - `liveness_check: false`.

    Only RouterOS builds the tunnel, and it does not have a setting for the other keys. Thus `remote_identity`, `nat_traversal`, `nat_keepalive`, and the `interval` and `retries` of a liveness check are not available at this time.

    The selectors have no sequence in the model, thus two selectors of a device must not match the same traffic. Between two devices of the project, each end writes the same selectors from its side.

    RouterOS 7.24 writes a profile, a proposal, a peer, an identity, and a policy for each selector, with the name of the tunnel. It rejects these configs:
    - AES-GCM in IKE.
    - A `local_address` in a VRF.
    - A `ca_certificate` together with a different certificate that has no private key. IKE accepts a certificate that one of the two signed.

    The test was between two CHR routers with 7.24.6, through a third router that counted only ESP. The test had these steps, and the plan was empty after each step:
    - IPv4 and IPv6 between two networks.
    - Different algorithms, and no liveness checks.
    - Certificates.
    - The removal.

    FortiOS rejects the tunnel, because Circuit does not build it at this time: no FortiGate is in CI. The IPsec model of OpenConfig shows only the state of route-based tunnels. IKEv1 is not available, and it is possible that Circuit will not add it, because RFC 9395 deprecates it.

- **204.** This adds a tunnel in a VRF, which decision 148 did not include ([#359](https://github.com/takodotid/circuit/issues/359)). The `vrf` of a route-based tunnel is the VRF in which its interface routes. This applies to its addresses and to the routes through it. IKE and ESP go out from `local_address`, in the routing table that contains that address.

    FortiOS writes `vrf` on the interface of the tunnel, as on all interfaces. In the 6.2 reference of Fortinet, the value is from 0 to 31. The FortiGate-6000 handbook for 6.2 puts the interface of a tunnel in a VRF. The key is experimental on FortiOS, because no FortiGate is in CI.

    A policy-based tunnel does not accept `vrf`. RouterOS runs IKE only in the main routing table, as the manual of MikroTik states. The test was on a CHR with 7.24.6, with the port to the peer in a VRF that had the route to the peer. IKE then logged `sendmsg (Network unreachable)`. Thus RouterOS rejects a `local_address` in a VRF.

- **205.** This adds checks for revoked certificates, which decision 153 did not include ([#359](https://github.com/takodotid/circuit/issues/359)). The certificate of a CA in `system.certificates` accepts `crl_url`. That is the URL where the CA publishes its certificate revocation list (RFC 5280 §5), through HTTP. In RFC 4945 §3.2.3, a device configures the revocation checks for each CA.

    The device downloads the list, and downloads it again as the age of the list increases. It rejects each certificate in the list. This applies to the certificate of an IPsec peer and to all other certificates.

    RouterOS writes a `/certificate crl` entry, and enables `crl-download` and `crl-use`, which apply to the full router. With these settings, RouterOS rejects a certificate that points to the list of a CA without `crl_url`. Thus Circuit rejects a CA without `crl_url` together with a CA that has it.

    The test was on two CHR routers with 7.24.6. With the list, office-01 rejected the revoked certificate of office-02, and then accepted its good certificate. The plan was empty after each step.

    FortiOS writes an entry of `vpn certificate crl` with the name of the CA and its `http-url`, from the 6.2 reference of Fortinet. This entry is experimental, because no FortiGate is in CI. OCSP (RFC 6960) is not available at this time, because RouterOS 7.24 does not have it.

- **206.** `routing.mpls.rsvp_te` runs RSVP-TE (RFC 3209) together with LDP ([#354](https://github.com/takodotid/circuit/issues/354)). This replaces the part of decision 146 that did not include RSVP-TE. It uses the MPLS TE names of OpenConfig.

    `interfaces` contains each link, with the `bandwidth` that tunnels can reserve on it. The bandwidth of a link is a rate, as in RouterOS, Junos, and VRP. It is the maximum reservable bandwidth of RFC 3630. OpenConfig uses a percentage of the link as an alternative.

    `tunnels` contains the tunnels that this router starts, each with `destination`, `bandwidth`, and one path. The path is `explicit_path` or `cspf: true`. `explicit_path` is a list of hops, `{ address, hop_type }`, the same as the explicit route objects of OpenConfig. The list is part of the tunnel, thus it has no name.

    A tunnel is not an interface. OpenConfig puts it below its label switched paths, RouterOS 7 does not have an interface for it, and no route points into it. The tunnel starts at the LSR ID, thus it needs LDP. LDP also signals the pseudowires that go through the tunnel.

    CSPF reads the traffic engineering data of OSPF. An area enables that data with `traffic_engineering: true` (RFC 3630, `traffic-engineering-enabled` in OpenConfig). `validate` checks these conditions:
    - A tunnel has a path.
    - A tunnel stops at a different router.
    - RSVP-TE is on each router of the project that a tunnel goes through or stops at.

    RouterOS writes `/mpls traffic-eng` entries and a path with the name of its tunnel. It writes the LSR ID as `from-address` and as `mpls-te-address` of OSPF, and it writes `mpls-te-area`. It rejects a second area with traffic engineering. In the tests, each procedure that disabled traffic engineering caused a crash of the routing process of RouterOS. Thus, if a plan disables traffic engineering, Circuit stops with a problem.

    RouterOS sends into a tunnel only the pseudowires for which the remote PE is the destination of the tunnel. This applies to a static pseudowire and to a pseudowire that BGP signals. The traffic of an L3VPN stays on LDP.

    The test was on RouterOS CHR in CI. A pseudowire went through a tunnel by label, along an `explicit_path` through a P router. Then it went through the link between the two PEs, along a path that CSPF calculated. A tunnel that reserved more than the bandwidth of a link did not start.

    These functions are not available at this time: IS-IS traffic engineering (RFC 5305), secondary paths, priorities, affinities, automatic bandwidth, and fast reroute. RouterOS 7.24 does not have fast reroute. Junos rejects RSVP-TE while its MPLS is experimental. All platforms other than RouterOS reject the traffic engineering of OSPF.

- **207.** Circuit does not build segment routing (RFC 8402) at this time, and there is no key for it ([#354](https://github.com/takodotid/circuit/issues/354)). RouterOS 7.24 does not have it: it is not in the manual, and not in the menus of a CHR.

    Juniper has documentation of SR-MPLS with IS-IS and OSPFv2 on the QFX5100 from Junos 17.2R1, thus 21.4 has it. It is in the Advanced Feature License, which MPLS also needs. The QFX5100 here does not have that license (decision 146).

    Huawei has documentation of segment routing only on the CE12800 in V200R005. The MPLS guide of the CE6800 switches contains LDP and MPLS QoS, thus a CE6855 does not have segment routing.

    Circuit will add a key only when a device can run segment routing. The key also needs a test on that device, with the approval of the owner.

- **208.** An RSVP-TE tunnel accepts more of the MPLS TE options of OpenConfig, which decision 206 did not include ([#378](https://github.com/takodotid/circuit/issues/378)).

    `secondary_paths` contains paths, each with a name as its key. The tunnel moves to them while its primary path is not active, and it tries them in the sequence of the config. It moves back when the primary path is active again. `standby` prepares a path before the tunnel needs it.

    A project writes `setup_priority` and `hold_priority`, from 0 to 7, only together. The setup priority must not be higher than the hold priority (RFC 3209, section 4.7.3).

    `routing.mpls.rsvp_te.admin_groups` gives names to the bits of the administrative group of RFC 3630. A name has the same bit on all routers. A link can be in some of these groups. A path that CSPF calculates uses or does not use the links of a group, with `exclude_group`, `include_all_group`, and `include_any_group` (RFC 3209, section 4.7.4). Thus an `explicit_path` does not accept a group.

    With `record_route`, each router records its address and label (RFC 3209, section 4.4). Each secondary path is a path of the device with its name, which the project writes in full.

    RouterOS ignores the priorities and the record route of a tunnel, thus Circuit writes them on each path of the tunnel. The groups of a link go in `resource-class`, and the groups of a path go in `affinity-*`. RouterOS prepares only the first secondary path that can start, thus it accepts `standby` only on the first secondary path.

    The test was on RouterOS CHR in CI:
    - A tunnel through a P router moved to its secondary path while the link from the P router to the remote PE was not active. Then it moved back, with its recorded route.
    - A tunnel of priority 0 got the bandwidth of a link from a tunnel of priority 7, and the second tunnel stopped. When their priorities changed, the bandwidth went back.
    - CSPF did not use a link in the `leased` group for a tunnel. It kept a tunnel on fiber because of the group of a link of the P router, which OSPF announced.

- **209.** Automatic bandwidth, and RSVP-TE without LDP, are not available at this time, and there is no key for them ([#380](https://github.com/takodotid/circuit/issues/380)).

    RouterOS 7.24.6 accepts an `auto-bandwidth-range`. However, a tunnel that transmitted approximately 530 kbit/s for some minutes kept its `bandwidth`. Without a reserved bandwidth, it kept the minimum of the range, and not the rate that it transmitted. Circuit can add automatic bandwidth when a device reserves the rate that a tunnel transmits.

    A tunnel can start at each address of the router. With LDP disabled, a VPLS for which BGP finds the PEs went through a P router in tunnels. However, no route can point into a tunnel, and OSPF does not have a setting that sends routes into a tunnel. The traffic of an L3VPN stays on LDP (decision 206), and a static pseudowire needs LDP. Thus Circuit keeps tunnels at the LSR ID, together with LDP. A core without LDP, only for the VPLS of BGP, needs a decision of the owner.

- **210.** This adds IPsec remote access (RFC 7296 §1.1.3, §2.19), which decisions 148, 153, and 203 did not include ([#358](https://github.com/takodotid/circuit/issues/358)). It is `services.ipsec_remote_access.<name>`, for laptops and phones that connect from all locations, and not for one permanent peer. Remote access gives a service to hosts, as the PPPoE server does, and it has no interface on RouterOS. Thus it is in `services`, and not in `interfaces` or `firewall.ipsec`.

    It accepts these keys:
    - `description`, `local_address`, `ike`, and `esp`, as a policy-based tunnel does.
    - `pool`, the first and last IPv4 address, and `dns`, as the PPPoE server does. Each client gets one address and the DNS servers in the configuration payload of IKEv2 (§3.15).
    - `traffic_selectors`, a list of `{ local_prefix }`, each an IPv4 prefix. The SA of a client transmits only the traffic between its address and these prefixes. The device narrows the selectors that the client requests to these prefixes (§2.9).
    - `certificate`, with which the device authenticates. RFC 7296 §2.16 makes this mandatory also with EAP.

    Users authenticate with one of two methods. One is EAP, which the device sends to the `radius` servers (RFC 3579). The other is a certificate that `ca_certificate` signed and did not revoke (decision 205).

    `validate` makes sure that a pool does not contain `local_address` or the addresses of a different pool. It also makes sure that no selector matches the traffic of a selector of a policy-based tunnel.

    These functions are not available at this time: IPv6, a key that the two ends share, the identities of users, accounting settings, and liveness checks. OpenConfig has no model for remote access.

    FortiOS rejects it, because Circuit does not build it at this time. Its dial-up IPsec is a phase 1 of `type dynamic` with `mode-cfg`, and RADIUS users in a user group. No FortiGate is in CI. Junos, VRP, and Raisecom ROS reject it, because they reject IPsec.

- **211.** RouterOS 7.24 writes these entries for remote access, with the name of the entry in the config ([#358](https://github.com/takodotid/circuit/issues/358)):
    - An `/ip pool`, a profile, a proposal, a mode config, and a policy group.
    - A passive IKEv2 peer on `local_address`.
    - An identity with `generate-policy=port-strict`, and `auth-method=eap-radius` or `digital-signature`.

    It also writes RADIUS servers with `service=ipsec`.

    RouterOS does not narrow the traffic that a client requests to its policy templates, and it rejected a client that requested all traffic. Thus the `split-include` of the mode config contains the selector. RouterOS then narrows the traffic to that selector, and also sends the selector as a subnet in the configuration payload. With two selectors, RouterOS used only the first one. Thus RouterOS accepts one selector.

    A client can request each address that a template contains as its address. Thus the templates contain only the pool, as the minimum number of prefixes that contain the full pool. The mode config has `address-prefix-length=32` and `system-dns=no`. Without `system-dns=no`, a client gets the DNS servers of the router.

    RouterOS rejects a second remote access, because there is no test of it. It also rejects a remote access together with a `fast_path` rule. The manual of MikroTik states that the flows of such a rule bypass the policies of IPsec.

    The test was on a CHR with 7.24.6 in CI. `strongSwan` on the runner simulated a laptop, in a dedicated network namespace. The laptop used EAP-MSCHAPv2, and FreeRADIUS checked the login. The laptop got an address from the pool and the two DNS servers. It requested all traffic and got only the office network, and it connected to a host behind the router through ESP. FreeRADIUS got the accounting of the session.

    RouterOS rejected an incorrect password, and it rejected a laptop that requested an address that was not in the pool. Circuit changed these settings without a replacement: the pool, the DNS server, the selector, the algorithms, and a RADIUS server in a VRF.

    With certificates, RouterOS accepted the certificate of the laptop, with the email address in the certificate as the identity of the laptop. It rejected a revoked certificate and a certificate of a different CA. After the removal, no entry stayed, and the laptop could not log in. The plan was empty after each step.

- **213.** This replaces the part of decision 209 about RSVP-TE without LDP ([#380](https://github.com/takodotid/circuit/issues/380)). The owner made the decision that LDP stays mandatory with RSVP-TE, and that there is no plan for a core without LDP.

    On RouterOS 7.24, only a VPLS for which BGP finds the PEs can run without LDP. Usual routes, L3VPN traffic, and static pseudowires continue to need LDP. Circuit continues to reject automatic bandwidth, as in decision 209.

- **214.** This replaces the part of decision 166 in which VRP rejects the area ranges, the router priority, and the NBMA and point-to-multipoint links of OSPF. It also replaces the part of decision 178 about the cost of a range ([#351](https://github.com/takodotid/circuit/issues/351)).

    VRP writes a range as `abr-summary` with its mask in the view of its area, with `not-advertise` or `cost`. It writes a priority as `ospf dr-priority` on the VLAN interface. It writes a link as `ospf network-type nbma` or `p2mp`. The `neighbors` of an NBMA link are the `peer` lines of the process.

    A point-to-multipoint link sends its hellos by multicast on VRP. Huawei uses `peer` for neighbors only on NBMA links, and V200R005 does not have `p2mp-peer`. Thus VRP rejects the `neighbors` of such a link. The switch does not print priority 1, its default, thus Circuit does not write it.

    A CE6855 on V200R005 committed each setting with `commit trial`, on VLAN interfaces of VLANs with no ports. The next plan was empty. The switch also accepted a change and the removal in a candidate. In the campus example, the router of the museum became a CloudEngine, thus an example contains each key on VRP.

- **215.** This replaces the part of decision 178 in which VRP rejects virtual links ([#351](https://github.com/takodotid/circuit/issues/351)). VRP writes a virtual link as `vlink-peer` with the ID of the remote router, in the view of the area that the link goes through. The test was the same as that of decision 214.

- **216.** This replaces two decisions about IS-IS on VRP ([#351](https://github.com/takodotid/circuit/issues/351)):
    - The part of decision 173 in which IS-IS on a VLAN interface is experimental, and in which VRP does not build IS-IS authentication and BFD.
    - The part of decision 180 in which VRP builds no IS-IS authentication.

    VRP signs level 1 with `area-authentication-mode` and level 2 with `domain-authentication-mode`. The mode is `md5` for `hmac-md5`, or `hmac-sha256 key-id` for `hmac-sha-256`. VRP signs the hellos of each VLAN interface with `isis authentication-mode`. Circuit writes one line for each level, or one line for the two levels when they have the same key.

    V200R005 does not have HMAC-SHA-1, and the CE6855 rejected `hmac-sha1`. A point-to-point link sends one hello for the two levels, and the switch rejected a key for one level there. Thus VRP rejects a key for each level together with a point-to-point link.

    BFD is `isis bfd enable` with the timers of the device. If a VLAN interface has an IPv6 address or runs IS-IS for IPv6, it first gets `ipv6 enable`, because the switch needs that line.

    A CE6855 on V200R005 committed each setting with `commit trial`, on VLAN interfaces of VLANs with no ports. The next plan was empty. The switch also accepted a change and the removal in a candidate. A new example, a data center on IS-IS, contains the two topologies, the leak, the keys with their IDs, and BFD on VRP. Thus the list of keys that are experimental on all platforms does not contain these keys.

- **217.** FortiOS builds these parts of OSPF, which decisions 166 and 178 did not include there ([#351](https://github.com/takodotid/circuit/issues/351)):
    - The `ranges` of an area.
    - The `priority` of an interface.
    - NBMA and point-to-multipoint links with their `neighbors`.
    - The `virtual_links` of the backbone.

    A range is an entry of the `config range` of its area, in OSPF or in OSPFv3, as its family. FortiOS 6.2 has no cost for a range, thus FortiOS rejects the `cost` of a range. The cost of the range is the largest cost in it, as in RFC 2328.

    A neighbor is an entry of the `config neighbor` of OSPF. The device puts the neighbor on the link with the network that contains it. A point-to-multipoint link with `neighbors` is `point-to-multipoint-non-broadcast`, which sends its hellos only to those neighbors. The device needs a cost for each neighbor there. Thus Circuit writes the `cost` of the link on each neighbor, and `cost` is mandatory on such a link.

    A virtual link is an entry of the `config virtual-link` of the transit area, with the ID of the remote router as its name. The entry for OSPFv3 is the same.

    The test was on a FG-3700D on 6.2.2, in a test VDOM against a second VDOM, through a link between them:
    - The second VDOM elected the firewall as its DR at priority 200, and not at 0.
    - The second VDOM got the advertised range at the largest cost in it, and it did not get the range without an advertisement.
    - An adjacency started through an NBMA link.
    - An adjacency started through point-to-multipoint links, which sent their hellos to 224.0.0.5. With a neighbor in the config, the links sent hellos only to that neighbor.
    - A virtual link of each version started immediately through area 1, and transmitted the routes to the networks of the remote area.

    Circuit applied each setting, read it back, changed it, and removed it. The plan was empty after each step.

- **218.** FortiOS writes `routing.isis.level2_to_level1` (decision 173) as `redistribute-l2` for IPv4 and `redistribute6-l2` for IPv6 ([#351](https://github.com/takodotid/circuit/issues/351)). Each has an access list with the name of the policy, in `router access-list` and `router access-list6`. FortiOS 6.2 does not accept a prefix list or a route map there.

    The `prefix` of a rule matches only that prefix (`exact-match`). The prefixes of a prefix set also match the more-specific prefixes in them. A rule without a prefix and without a prefix set matches `any`. An access list does not have a prefix length, thus FortiOS rejects `prefix_length` in the policy.

    It is experimental. On a FG-3700D on 6.2.2, Circuit applied it, read it back, changed it, and removed it. The plan was empty after each step, but the test did not show a leak of a level 2 route. IS-IS does not run on a link between VDOMs or on a GRE tunnel, thus no IS-IS neighbor could send such a route.

- **219.** This replaces the part of decision 203 in which FortiOS rejects a policy-based tunnel ([#351](https://github.com/takodotid/circuit/issues/351)). FortiOS writes the tunnel as a `vpn ipsec phase1` with the name of the tunnel, which does not create an interface. For each traffic selector, it writes these entries:
    - A `vpn ipsec phase2`, with the name of the tunnel and a number: `-1`, `-2`, and up.
    - A firewall policy with `action ipsec`. The policy accepts traffic from the local prefix to the remote prefix, and `inbound enable` lets the traffic of the remote end in.

    FortiOS 6.2 does not accept `action ipsec` with the interface `any`. `dstintf` must be the interface that the tunnel goes out through. `srcintf` contains each interface to which one of these conditions applies:
    - Its network contains the local prefix.
    - Its network is in the local prefix.
    - A static route in the local prefix goes out through it.

    FortiOS rejects a local prefix without such an interface. The policies of the tunnel come before the policies of the forward chain. If a forward rule comes before them, it lets their traffic out without encryption. Thus the policies of the tunnel accept the traffic of the selectors independently of the rules in the chain.

    FortiOS 6.2 does not have IPv6 for policy-based tunnels. Its phase 1 does not accept `ip-version 6`, its phase 2 does not accept `subnet6`, and `firewall policy6` does not accept `action ipsec`. Thus FortiOS rejects IPv6 ends and selectors. The name of a phase 1 or a phase 2 has a maximum of 35 characters.

    The test was on a FG-3700D on 6.2.2, in a test VDOM against a second VDOM, through a link between them. With a key, the SA of each selector started. Pings went through in ESP in the two directions, as the counters of each end showed. Circuit then made these changes without a replacement: different algorithms, AES-GCM in ESP without PFS, no liveness checks, and a second selector.

    The test then used certificates, with the subject of the remote end as its peer ID. Then Circuit removed the tunnel. The plan was empty after each step.

    This also replaces the part of decision 204 in which `vrf` is experimental. A test on FortiOS showed the `vrf` of a route-based tunnel. The test had the same second VDOM, and a tunnel with its interface in VRF 1. The tunnel started with IKE and ESP from an interface in VRF 0. Its network was in VRF 1, and pings went through it. Circuit then moved the tunnel out of the VRF and removed it, and the plan was empty after each step.

- **220.** This replaces the part of decision 166 in which Junos rejects these OSPF settings ([#351](https://github.com/takodotid/circuit/issues/351)). Junos writes the `ranges` of an OSPF area as `area-range`, each in the OSPF version of its family, with `restrict` for `advertise: false`. It also writes the `priority` of an interface.

    A `non-broadcast` link is `interface-type nbma` with each of `neighbors` as `neighbor <address> eligible`. The reference of Juniper states that a neighbor without `eligible` cannot become the DR. In Circuit, the `priority` of each router controls that.

    A `point-to-multipoint` link is `interface-type p2mp` with each neighbor, or with `dynamic-neighbors` when it has no neighbor. The example of Juniper lists each neighbor, because such a link does not find a neighbor automatically.

    `commit check` accepted the settings on tako-tor-01 (QFX5100, 21.4R3-S8.5) in a private candidate when Circuit set, changed, and removed them. After each step, the plan against the output of the candidate was empty. The test did not commit the settings, and no neighbor used them. Thus they are experimental.

- **221.** This replaces the part of decision 178 in which Junos rejects virtual links and the cost of a range ([#351](https://github.com/takodotid/circuit/issues/351)). Junos writes a virtual link as `virtual-link neighbor-id <router_id> transit-area <transit_area_id>` in the backbone. It writes the link for each OSPF version that the device runs, also in a VRF. The QFX5100 accepted an OSPFv3 virtual link together with the OSPFv2 virtual link, which RouterOS 7.24 does not run.

    The `cost` of a range is `override-metric`, which starts at 1, thus Junos rejects a cost of 0. The plan deletes a virtual link by its `neighbor-id` and its `transit-area`, because the switch rejects a `delete` that does not contain the two values. The test was the same as that of decision 220, thus these settings are experimental.

- **222.** This replaces the part of decision 202 in which Junos rejects EVPN ([#351](https://github.com/takodotid/circuit/issues/351)). Junos writes the EVPN through VXLAN of decision 201 in the default switch of a QFX5100, as in the documentation of Juniper. It writes these parts:
    - `protocols evpn` with `encapsulation vxlan`, `multicast-mode ingress-replication`, and the VNI of the segment in `extended-vni-list`.
    - `switch-options` with `vtep-source-interface lo0.0`, and the `route-distinguisher` and the `vrf-target` of the segment.
    - `vxlan vni` on the VLAN of the segment.

    Junos rejects these configs:
    - A second segment, because the default switch is one EVPN instance with one route distinguisher.
    - A `local_address` other than the one IPv4 address of the primary loopback.
    - A number of import targets or export targets other than one, because the switch needs one of each.
    - A VLAN interface on the VLAN of the segment. In the documentation of Juniper, a QFX5100 is a VTEP that does not route VXLAN.
    - A port, a MAC address, and a description, for which the switch has no setting.
    - A prefix limit on a session that transmits `l2vpn-evpn`.

    A session that transmits `l2vpn-evpn` gets `family evpn signaling`. Its import and export start with `circuit-evpn`, which accepts EVPN routes. Thus the policies of the session apply only to its `ipv4` and `ipv6` routes, as in decision 201. If an AS in a route distinguisher or target is more than 65535, Junos writes it with `L`, because the switch prints it with `L`.

    `commit check` accepted the config on tako-tor-01 (QFX5100, 21.4R3-S8.5) in a private candidate when Circuit set, changed, and removed it. The switch showed warnings for the `evpn-vxlan`, `vxlan`, and `bgp` licenses, which it does not have. Each plan against the candidate was empty. The test did not commit the config, thus it is experimental.

- **223.** This replaces the parts of decisions 172 and 196 in which Junos does not build classes and schedulers ([#351](https://github.com/takodotid/circuit/issues/351)). Junos writes a forwarding class for each class of `qos.classes`, with the name of the class. Its queue is the position of the class in the list. Thus a QFX5100 accepts 8 classes, the number of its unicast queues.

    The switch classifies a packet when the packet comes in. It uses classifiers with the name `circuit`, on each port and LAG that is switched or has an address. The classifiers are on unit 0 of a switched port, or directly on a routed port, as in the table of Juniper for the QFX5100.

    The DSCP classifier lists all 64 DSCPs. Each DSCP is in its class or in the default class. Thus no DSCP goes into a default forwarding class of the switch. The IEEE 802.1p classifier lists all 8 PCPs.

    When a port has a DSCP classifier, the switch classifies all IP packets by their DSCP. Thus, for a DSCP that no class lists, the switch cannot then use the PCP, which decision 196 specified. As a result, Junos classifies by DSCP, with all PCPs in the default class, or it classifies by PCP. It rejects classes that list the two.

    If the classes list PCPs, a port without tags gets a DSCP classifier with all DSCPs in the class of PCP 0. Such a port is an access port or a routed port. Decision 196 gives PCP 0 to its packets. A trunk does not get a DSCP classifier, thus it also classifies IP packets by the PCP.

    A scheduler is a scheduler map with the same name. The map is on each port and LAG that uses it. This is port scheduling, and not ETS, which gives no bandwidth to a class that is not in its sets.

    A strict queue is `priority strict-high`, with its `max` as the `shaping-rate` of the queue. The `share` of a weighted queue is its `transmit-rate` in percent. The page of Juniper about QFX schedulers states that this rate is also a weight. By this weight, the queues divide the bandwidth that the strict queue does not use.

    Junos rejects these configs:
    - The `rate` of a scheduler. `show class-of-service` marks the `shaping-rate` of a port as ignored on a QFX5100.
    - More than one strict queue. The documentation of Juniper does not state that a QFX5100 sends from them in turns, and a QFX5200 sends from the higher queue first.
    - The `max` of a strict queue on a LAG, where the switch shapes each member.
    - A scheduler on a VLAN interface, which has no queues.
    - More than 8 classes.
    - Classes together with QinQ. QinQ frames come in on units that the switch does not classify.

    A QFX5100 sends broadcast, multicast, and flooded frames from different queues, which no class contains, and `validate` shows a warning about this. All these functions are experimental. On a QFX5100 on 21.4R3-S8.5, `commit check` accepted the config in a private candidate, and the next plan was empty. After each change and each removal, the plan was empty, but the test did not commit the config.

- **224.** This replaces the parts of decisions 159 and 194 in which Junos does not build marking ([#351](https://github.com/takodotid/circuit/issues/351)). Junos writes `qos.marking` as a filter for each family, `circuit-marking` and `circuit-marking-v6`. It is the input filter of each VLAN interface, routed port, routed LAG, and GRE tunnel that has an address of the family. The packets that the switch routes come in there.

    Each rule is a term, `1`, `2`, and up, with its description after its number. The last term, `circuit-default`, accepts all other packets. A term matches the same values as the rule: the addresses, the protocol, the ports, and the DSCP that the packet comes in with. The DSCP is `dscp` for IPv4 and `traffic-class` for IPv6. Ports without a protocol match TCP and UDP.

    The term sets the DSCP with the same names. It then sets the forwarding class of `class` with `loss-priority low`, which Junos needs. Then it accepts the packet, thus marking stops at the first rule that matches.

    The switch classifies a packet when the packet comes in (decision 223). However, decision 172 classifies by the DSCP that a packet goes out with. Thus a rule that sets a DSCP but no class also sets the class of that DSCP. If the classes list PCPs, the class does not change. The filter also examines the packets to the switch, but this has no effect on the packets that the switch sends.

    Junos rejects these configs:
    - `pcp`. A QFX5100 sets a PCP only with a rewrite rule on the port that a packet goes out through. That rule applies to all packets of a class, and this includes the packets that the switch bridges.
    - `out_interface`. An input filter cannot match it.
    - A routed port with an `ingress_acl`, which does not accept a second filter.

    Circuit does not build `in_interface` on Junos. Marking is experimental. `commit check` accepted the config on a QFX5100, and the plan was empty after each change and each removal. However, the test did not commit the config.

- **225.** Junos rejects the `depth_packets` and the `red` of a queue (decision 193) and `rate_limit.per_prefix` (decision 195), and the error gives the cause ([#351](https://github.com/takodotid/circuit/issues/351)).

    A QFX5100 gives a queue a part of the buffer of its port, in percent of the bytes (`buffer-size percent`). Its RED is a drop profile in percent of that buffer. Thus the two settings are not a number of packets. `show class-of-service` marks `buffer-size exact` and `temporal` as ignored there.

    `prefix-action` is the policer of Junos for each prefix. The switch marks it as ignored on a QFX5100, and it has no other policer for each prefix.

- **226.** This replaces the parts of decisions 159, 172, 193, and 194 in which FortiOS does not build these functions ([#351](https://github.com/takodotid/circuit/issues/351)):
    - Marking, and the class of a marking rule.
    - Classes and schedulers.
    - The depth of a queue.

    FortiOS classifies sessions, not packets, and the owner accepted this. The first packet of a session selects the class of all its packets, in the two directions. The traffic that the firewall sends or receives uses `default_class`. A marking rule is a shaping policy. It marks the packets that go in the direction of the first packet, and does not change the DSCP of the replies.

    Each class is a `firewall traffic-class` with the same name. Its number starts from 2, in the sequence of `qos.classes`, thus the maximum is 30 classes. A session uses the first shaping policy that matches its first packet. The policies have this sequence:
    - A policy for each marking rule, with `diffserv-forward` for its DSCP. Its `class-id` is that of its `class`, or of the class that lists the DSCP that it sets.
    - A policy for each DSCP that a class lists, with `tos-mask 0xfc`, in each family.

    A session that no policy matches gets `default_class`, the `default-class-id` of each profile.

    A scheduler is a shaping profile with the same name, `type queuing`. An interface uses it as `egress-shaping-profile`, with the `rate` of the scheduler as `outbandwidth`. Thus `rate` is mandatory on FortiOS. The queues of a scheduler have these settings:
    - A strict queue is priority `top`. Its `max` is its `guaranteed-bandwidth-percentage` and its `maximum-bandwidth-percentage`, an integer percentage of the rate. Thus `max` is mandatory on FortiOS.
    - A weighted queue is priority `low`, and it can use all of the rate. Its `guaranteed-bandwidth-percentage` is its share of the rate that the strict queues do not use, rounded down to an integer percentage.
    - `depth_packets` is the `limit` of the entry, from 5 to 10000.

    FortiOS rejects these configs:
    - `red`. FortiOS also has a `red-probability`, for which Circuit has no key.
    - Classes by PCP, and the `pcp` of a marking rule. The shaping policies of 6.2 do not have them.
    - Marking or classes together with a `rate_limit`, because a session uses only one shaping policy.
    - Marking or classes together with `system.hardware_offload` or a `fast_path` rule. The 6.2.1 release notes of Fortinet list bug 469798, an egress shaping profile that does not shape offloaded traffic. FortiOS tells the user to write `system.hardware_offload: false`.
    - `rate_limit.per_prefix`. The per-IP shaper of FortiOS counts all packets of a session against the address that started it. Thus a session from an external address counts against the remote end.

    The test was on a FG-3700D on 6.2.2, in a test VDOM between three other VDOMs. The links between VDOMs do not have offload. Some pings had the EF mark, which a VDOM before the test VDOM gave them. Those pings went into the strict class with its maximum of 10 kbit/s. Pings without a mark went into the default class. The result was the same in the two families.

    A marking rule changed EF into AF41. The next VDOM received the packets with AF41 in the two families, and the session used the AF41 class. A change then set the `class` of a marking rule together with DSCP `cs0`. The change also increased the strict queue to 20 kbit/s, and changed the shares and a depth. The next VDOM then received the pings with `cs0`, and they used 20 kbit/s.

    Circuit applied each step and read it back, and the plan was empty after each step. After the removal, no entry stayed on the device.

- **227.** This replaces the part of decision 210 in which FortiOS rejects remote access ([#351](https://github.com/takodotid/circuit/issues/351)). FortiOS writes a remote access as a dial-up phase 1, `type dynamic` with `mode-cfg`, and a phase 2. The two have the name of the remote access, and are in root.

    The phase 1 listens on the interface that has `local_address`, and signs with `certificate`. It gives each client an address from `pool` and the servers in `dns`, a maximum of three. If the config does not set `dpd`, the device prints `dpd on-idle` and `dpd-retryinterval 60`. Thus Circuit writes these two lines.

    The `src-subnet` of the phase 2 is the one traffic selector. When a client requests all its traffic, the device narrows that to the selector and the address of the client. Circuit accepts one selector, as in the test.

    FortiOS accepts users with certificates through the `user peer` of the CA. With EAP, the RADIUS servers are one entry with the name of the remote access. The device queries them in sequence, and each has an accounting server. They are in a user group with that name and `-users`, which `authusrgrp` contains. A group cannot have the name of a RADIUS server.

    FortiOS rejects these keys:
    - `acct_port`. After Circuit goes into a VDOM, the first `show` did not show the port of an accounting server.
    - The `vrf` of a RADIUS server. FortiOS 6.2 does not have a setting for it.

    A client connects only when a firewall policy accepts traffic from the tunnel. Thus the forward chain must accept the traffic of the clients, by the addresses of the pool, as on RouterOS.

    The test was on a FG-3700D on 6.2.2, in a test VDOM. The client was a second VDOM, a FortiGate phase 1 with `mode-cfg` and a certificate. The client got an address from the pool, and the device narrowed its traffic to the selector. The client connected to a host behind the firewall through ESP. The device rejected a certificate that a different CA signed. Circuit changed the pool, DNS server, algorithms, and PFS without a replacement, and the client connected again with an address of the new pool.

    With EAP, Circuit applied the config, read it back, changed it, and removed it, and the plan was empty after each step. No RADIUS server was available, thus EAP is experimental. A FortiGate client did not show the DNS servers that it got, thus only the plan showed them.

- **228.** The `remote_identity` of a FortiOS tunnel (decision 181) and the `crl_url` of a CA (decision 205) stay experimental. The tests were on a FG-3700D on 6.2.2 ([#351](https://github.com/takodotid/circuit/issues/351)).

    A route-based tunnel in a test VDOM had a second VDOM as its peer. The tunnel had the config that Circuit writes: a `user peer` of the CA, and `subject "CN=ctest-b"` with `subject-match value`. As the responder, the device accepted `CN=other-1` of the same CA, and it accepted `CN=ctest-bb`. IKE debug showed `certificate validation succeeded`.

    With only the CA, as in a tunnel with `ca_certificate`, the device accepted a certificate of a CA that the VDOM does not have. A `cn` with `cn-match value` rejected `CN=other-1`, but accepted the certificate of the other CA. A dial-up tunnel rejected the certificate of the other CA (decision 227).

    The second VDOM contained each certificate that it sent, and it was on the same FortiGate. This is a possible cause. Thus this needs a test with a peer on a different device. The test must show if FortiOS rejects an incorrect subject, or a certificate of a different CA. No HTTP server that could supply a list of revoked certificates was available to the test VDOMs.

- **230.** This replaces the parts of decisions 172, 194, and 196 in which VRP does not build these functions ([#351](https://github.com/takodotid/circuit/issues/351)):
    - Classes, and classes by PCP.
    - Schedulers.
    - The class of a marking rule.

    On VRP, a port has 8 queues, thus a device has a maximum of 8 classes. `default_class` uses queue 0. The other classes use queue 1 and up, in the sequence of `qos.classes`.

    A DiffServ domain with the name `circuit` puts each DSCP, or each PCP, into the queue of its class. Circuit writes a line only where the queue is different from the default mapping of the switch. The domain keeps the color of each DSCP. All ports trust the domain, with `trust dscp` when a class other than the default lists a DSCP. All ports keep the PCP that a packet comes in with (`qos phb marking 8021p disable`). Without this setting, the switch writes the PCP from the queue.

    A port trusts the DSCP or the PCP. It cannot use the DSCP first and then the PCP, as in decision 196. Thus VRP rejects classes that list the two.

    A scheduler is on a port, and it has these parts:
    - Its strict queue is PQ, and `qos queue <n> shaping` shapes it to its `max`.
    - Its weighted queues are DRR, with each `share` as a weight.
    - Its `rate` is `qos lr`.

    The switch sends from its strict queues in sequence, the highest queue first, but the strict queues of decision 172 send in turns. Thus VRP rejects a second strict queue. A port without a scheduler keeps the settings of the switch, with PQ for all queues.

    The `class` of a marking rule is `remark local-precedence` in a dedicated behavior, with the name of the rule. A rule that writes a DSCP also sets the queue of the class of that DSCP. This is because the switch classified the packet by the DSCP that it came in with.

    VRP rejects these configs:
    - A scheduler on a LAG or a VLAN interface, and classes together with a LAG, because no Eth-Trunk accepted the trust settings.
    - `depth_packets` of decision 193, thus `red`. V200R005 does not set a depth for a queue.
    - `rate_limit.per_prefix` of decision 195. The CE6855 does not have CAR for each address.

    A CE6855 on V200R005 committed classes by DSCP and by PCP, a scheduler, and marking rules with a class. The test used `commit trial` on a port that had no function and no optic. The next plan was empty, but not for two items:
    - The ports of the owner, which the test did not change.
    - The marking policy, which the test applied to that port and not to the full switch.

    The switch also accepted a change and the removal in a candidate, and the plan against `display configuration candidate merge` was the same. No packet went through the port, thus these functions are experimental, as marking is in decision 174.

- **231.** This replaces the part of decision 202 in which VRP rejects EVPN ([#351](https://github.com/takodotid/circuit/issues/351)). VRP writes the EVPN through VXLAN of decision 201 as in the documentation of Huawei for CloudEngine switches. It writes these parts:
    - `evpn-overlay enable`.
    - A bridge domain for each segment, with the VNI as its number. It has `l2 binding vlan` for its VLAN, and `vxlan vni`. Its `evpn` view has the `route-distinguisher` of the segment and a `vpn-target` for each target.
    - `interface Nve1` with `source`, the `local_address` of the segments. For each segment, `vni <vni> head-end peer-list protocol bgp` floods to the VTEPs that BGP finds.

    VRP enables a session that transmits `l2vpn-evpn` in `l2vpn-family evpn`. That view has `policy vpn-target` by default, which accepts only the routes with targets that a segment imports. The switch enables all IPv4 sessions in the IPv4 family until a command disables them there. Thus a session only for `l2vpn-evpn` gets `undo peer <address> enable` in the IPv4 family. It does not get a route-policy.

    Circuit does not build a loopback on VRP, thus the address of the VTEP is that of a VLAN interface. VRP rejects these configs:
    - A VNI above 16000000, which the CE6855 rejects.
    - `port` and `mac`, and an IPv6 VTEP.
    - A VLAN interface on the VLAN of a segment.
    - A route reflector client or a prefix limit together with `l2vpn-evpn`.

    The switch rejects a new route distinguisher until a commit of the `undo` of the previous one. That `undo` also removes the targets of the segment. Thus Circuit rejects a plan that changes a route distinguisher, and shows the correct procedure to the user.

    A CE6855 on V200R005 with the `CE-LIC-VXLAN` license committed a segment, its VTEP, and an iBGP session. The VTEP was on a VLAN interface of a VLAN with no ports. The session was to the address of a remote VTEP that was not in the test. The test used `commit trial`, and the next plan was empty.

    The switch also accepted a change of targets and the removal in a candidate, and the plan against `display configuration candidate merge` was empty. No remote VTEP came up, and the switch did not learn a MAC address. Thus EVPN on VRP is experimental.

- **234.** This decision replaces the part of decision 145 about `rate_limit.output` on Junos. On Junos, Circuit rejects `rate_limit.output`. The error tells the user to limit the traffic where it comes in, or on the far device. Circuit keeps `rate_limit.input`, which polices the traffic that comes in ([#398](https://github.com/takodotid/circuit/issues/398)).

    A QFX5100 on 21.4 accepts `class-of-service interfaces <port> shaping-rate` for a port. `commit check` and `display set` show no problem. However, `show class-of-service` marks the line as ignored on that platform. The Juniper documentation lists port shaping only for other models.

- **242.** On Junos, `routing.tables` and `routing.policy_routing` use the filter-based forwarding of Juniper ([#410](https://github.com/takodotid/circuit/issues/410)). A table is a `virtual-router` routing instance without interfaces, because a QFX5100 has no `forwarding` instance. Each address family has a RIB group, `circuit-tables` or `circuit-tables-v6`. The RIB group puts the interface routes of the `main` table in all tables. The Juniper example of filter-based forwarding does the same.

    Each family also has a filter, `circuit-policy-routing` or `circuit-policy-routing-v6`. The filter contains a term for each rule that can match the family, in the sequence of the rules. Circuit applies the filter to each interface of the `main` table that has an address of the family. These interfaces are VLAN interfaces, routed ports, routed LAGs, and tunnels. If a rule contains the name of an interface, that interface has a different filter, with the name of its unit. That filter also contains the rules for all interfaces.

    A rule to `main` accepts the packet, thus the `main` table routes it. `fallback: "main"` is a default route of the table to `inet.0` or `inet6.0`, with `next-table`. Thus Circuit rejects a different default route in the same table. It also rejects rules to one table that have different fallbacks. Circuit also rejects:
    - The `routing_table` of a BGP session
    - An `in_interface` that is in a VRF
    - Policy routing together with `qos.marking`
    - Policy routing together with the `ingress_acl` of a routed port.

    On tako-tor-01 (QFX5100, 21.4R3-S8.5), `commit check` accepted these settings in a private candidate. The test added, changed, and removed them. Each plan against the config that the candidate printed was empty. The test did not commit the settings, thus they are experimental.

- **243.** `commit check` on a QFX5100 can accept a feature that the Juniper documentation or Feature Explorer does not list for that model. Circuit then rejects the feature on Junos, as it rejects loose uRPF, because `commit check` validates only the syntax. It does not show that the switch runs the feature.

    On tako-tor-01 (QFX5100, 21.4R3-S8.5), `commit check` accepted IPFIX with its timeouts. However, Feature Explorer lists inline flow monitoring and IPFIX for no QFX5100. Thus Circuit exports only sFlow on Junos, and rejects `active_timeout` and `idle_timeout` ([#410](https://github.com/takodotid/circuit/issues/410)).

- **246.** This decision replaces the statement in decision 231 that VRP has no loopback. Circuit writes each loopback of `interfaces.loopback` as `interface LoopBack<number>` on VRP. The numbers start at 0, in the sequence of the config, the same as the loopback units of Junos. If a loopback has a new name or a new position, Circuit writes it again with its new number ([#413](https://github.com/takodotid/circuit/issues/413)).

    A loopback contains its description, VRF, addresses, and OSPF settings. The `local_address` of a BGP session or of a VTEP can be the address of a loopback. The VTEP stays experimental, because EVPN is experimental.

    A CE6855 on V200R005 committed a loopback with the two address families. The loopback was in a VRF, in OSPF, and the source of a session. The test used `commit trial`, and the next plan was empty.

- **247.** Circuit writes each tunnel of `interfaces.gre` as `interface Tunnel<number>` on VRP. The numbers start at 0, in the sequence of the config, the same as the loopback numbers of decision 246 ([#413](https://github.com/takodotid/circuit/issues/413)). A tunnel contains, in this sequence:
    - Its description
    - `tunnel-protocol gre`
    - `source` for `local_address`, and `destination` for `remote_address`
    - Its addresses and OSPF settings.

    Circuit does not have GRE between IPv6 addresses, or a tunnel in a VRF, on VRP. A CE6855 on V200R005 committed a tunnel that contained the two address families, and a static route through the tunnel. The test used `commit trial`, and the next plan was empty. No packet went through the tunnel.

- **254.** This decision is about routes on Raisecom ROS ([#418](https://github.com/takodotid/circuit/issues/418)):
    - A port without `portswitch` is a routed port.
    - A loopback is `interface loopback N`. Its number is its position in the config, and the first number is 1.
    - A static route can give the routed port or the VLAN interface that connects to its next hop.
    - A VRF contains interfaces and static routes. It has no description on this platform.
    - uRPF checks only IPv4.
    - ROS 6.5.2 has no setting that enables or disables IPv6 router advertisements. Thus Circuit rejects `ipv6_ra`.
    - Circuit does not have BGP, route policies, and IS-IS at this time.

    OSPF on ROS 6.5.2 has stub areas, NSSA areas, ranges without a cost, timers, priority, NBMA links, and MD5 keys. It has no point-to-multipoint link and no virtual link. A loopback does not accept OSPF settings, because it has no adjacency.

    tako-mmr-01 accepted and printed each of these settings, and each plan after that was empty. However, the switch restarted one to two minutes after a plan removed an OSPF process in a VRF. Its log showed no cause. Thus the new settings of OSPF, and uRPF, are experimental. Circuit rejects OSPF in a VRF until we know the cause. We did no more tests there.

- **261.** On FortiOS, Circuit writes a TCP MSS clamp as the `tcp-mss` of an interface. The interface is the port, LAG, or VLAN interface in the `if.in_interface` of the clamp. Circuit does this only if `if` contains no other match and `mss` is a number. Thus Circuit rejects `path_mtu`, all other matches, and two values on one interface ([#422](https://github.com/takodotid/circuit/issues/422)).

    The test was on a FG-3700D on 6.2.2. For IPv4 and IPv6, the setting decreased the MSS of each routed SYN and SYN-ACK that came in on the interface. The setting did not change a smaller MSS, which is the correct behavior of a clamp.

    The test used three test VDOMs, with the clamp in the middle VDOM. Circuit added, changed, and removed the clamp, and each plan after that was empty. The SYN went out with the new MSS.

- **262.** This decision replaces the rule that Circuit rejects the `relay` of a DHCP server on FortiOS. Circuit writes that server the same as all other servers, on `interface`, with `network` and `gateway`. It writes no line for `relay`, because 6.2 has no setting for the address of the relay. FortiOS 7.4 adds `relay-agent`. The server replies to all relays in `network`, thus Circuit rejects a `relay` that is not in `network`, as on Junos ([#422](https://github.com/takodotid/circuit/issues/422)).

    The test was on a FG-3700D on 6.2.2. One server was for the network of the relay, and a second server was for a different network. A request through the relay got a lease from the server with the network that contained the address of the relay, `giaddr`. With only the second server, the request got no lease. A client on the server interface got no lease from the two servers.

    The test used three test VDOMs: a client, a relay, and the server from Circuit. The client got a lease from that server, and each plan after that was empty. The device rejected a server with a range that a different server had. Thus the plan identifies a server by its interface and network, and first deletes the servers that are not in the config.

- **263.** This decision replaces the rule that Circuit rejects the `vrf` of a management service and of SNMP on FortiOS. The `allowaccess` of each interface contains ping and the services of the VRF of that interface. If a service has no `vrf`, its VRF is the `main` table, as in the language. Before, a service was available on the interfaces of all VRFs ([#422](https://github.com/takodotid/circuit/issues/422)).

    The test was on a FG-3700D on 6.2.2, in test VDOMs. Circuit moved SSH into a VRF and then out of that VRF, and each plan after that was empty. SSH was available on the interface in VRF 1, and not on an interface in VRF 0. SNMP stays experimental, because the test had no SNMP manager.

    Circuit rejects `vrf` on NTP, DNS, syslog, and a RADIUS server. It also rejects traps together with the `vrf` of SNMP. 6.2 gives each of these only a source address. A RADIUS request from an address in VRF 1 continued to go out through the route of VRF 0. The Fortinet CLI reference for 7.6.1 adds `vrf-select`.

- **264.** On VRP, Circuit writes each server of `services.dhcpv6_server` as a DHCPv6 pool with the same name. The VLAN interface of the server has `dhcpv6 server` for the pool, and `dhcpv6 enable`. The `address prefix` of the pool is the smallest prefix that contains `pool`, and its maximum length is /127. `lease_time` gives the two lifetimes. Circuit writes an exclusion for the addresses of that prefix that are not in `pool` ([#415](https://github.com/takodotid/circuit/issues/415)).

    The switch has these limits:
    - A CE6855 rejected an exclusion of more than 1024 addresses. Thus Circuit rejects a pool with a larger exclusion.
    - The switch rejects a `-` in the name of a pool.
    - The switch rejects a new prefix that overlaps the previous prefix of the pool. Thus, for a changed prefix, the plan first removes the exclusions, and then the previous prefix.
    - The plan removes a pool only after its VLAN interface does not use it.
    - V200R005 has no prefix delegation.

    A line binds the pool to its interface, which is different from the DHCP server of decision 163. Thus a test on a switch is enough proof, although no host sent a request for an address. A CE6855 on V200R005C00SPC800 committed the pool with `commit trial`, and the next plan was empty. The switch accepted a change and the removal in a candidate.

- **265.** On VRP, Circuit writes `monitoring.flow_export` with `protocol: "netflow-v9"` as the NetStream of Huawei. It writes `netstream export ip version 9` and a maximum of two collectors, and the same for IPv6. Then, on each monitored port, it writes `netstream inbound ip`, `netstream inbound ipv6`, and the sampler ([#415](https://github.com/takodotid/circuit/issues/415)).

    `sampling` is mandatory, from 1 to 65535, because it is not known if the switch samples all packets without a sampler. The active timeout is an integer number of minutes, from 1 to 60. The idle timeout is from 5 to 600 seconds. The switch does not print its default values, which are 30 minutes and 30 seconds.

    A CE6855 on V200R005C00SPC800 committed it on a port that was not in service with `commit trial`. The plan after that was empty, but no packet went through the port. There is no test of IPFIX.

- **266.** On VRP, each probe of `monitoring.probes` is an NQA test, `nqa test-instance circuit <name>`. Its administrator is `circuit`, which only Circuit uses. The NQA test contains `test-type icmp`, its target, source, and VRF, `frequency` for `interval`, and `start now`. Its name does not accept a `-`, and has a maximum of 32 characters ([#415](https://github.com/takodotid/circuit/issues/415)).

    Before the switch changes an active NQA test, it shows a question and stops the test. The switch does not delete an active test. Thus, to change a test, the plan first stops the test, and starts it again as the last step. To remove a test, the plan stops the test, and deletes it after all other steps.

    A CE6855 on V200R005C00SPC800 committed and started the tests with `commit trial`, and the plan after that was empty. The switch accepted a change and the removal in a candidate.

- **272.** This decision replaces the statement in decision 228 that the `remote_identity` of a FortiOS tunnel stays experimental. Thus `remote_identity` is not experimental on FortiOS. FortiOS continues to accept only a distinguished name ([#423](https://github.com/takodotid/circuit/issues/423)).

    The test had a route-based tunnel in a test VDOM of a FG-3700D on 6.2.2. Its peer was a CCR2216 on RouterOS 7.24.6. The link was a test VLAN of the LAG between the two devices. The results were:
    - With only `ca_certificate`, as Circuit writes it, the tunnel came up with a certificate that its CA signed.
    - The tunnel rejected a certificate of a different CA, with or without that CA in the VDOM.
    - With `CN=ctest-r1` as the `remote_identity`, the tunnel came up with that subject.
    - The tunnel then rejected `CN=ctest-r2` and `CN=ctest-r11` of its CA, and a `CN=ctest-r1` of a different CA.

    Each result was the same when the FortiGate started IKE and when the peer started it. In decision 228, the tunnels between two VDOMs accepted those certificates because the other VDOM contained each of them.

- **273.** This decision replaces the statement in decision 228 that the `crl_url` of a CA on FortiOS stays experimental. Thus `crl_url` is not experimental on FortiOS. FortiOS downloads a list again when the list expires. This is from the Fortinet documentation, because no test waited for it ([#422](https://github.com/takodotid/circuit/issues/422)).

    The test was in a test VDOM of a FG-3700D on 6.2.2. A CCR2216 on RouterOS 7.24.6 signed the CA with `ca-crl-host`, and its `www` service published the list through HTTP. The `vpn certificate crl` entry of the plan immediately downloaded the list. A sniffer showed that the download came from the test VDOM, through the routes of that VDOM. The next plan was empty.

    With a certificate that the CA signed, the tunnel came up. Then the CA revoked the certificate, and the FortiGate downloaded the list again. After that, IKE rejected the certificate with `Certificate is revoked`. IKE accepted a different certificate that the CA did not revoke. The test then removed the URL and wrote it again. The new entry immediately downloaded the list, and IKE rejected the revoked certificate again.

- **295.** On RouterOS, Circuit continues to reject `interfaces.ipsec`, as in decision 148. A test on a CHR with 7.25.2 gave a new cause. A route-based tunnel there is an XFRM interface with a policy group. The policies of the group contain `0.0.0.0/0` and `::/0` ([#433](https://github.com/takodotid/circuit/issues/433), [#460](https://github.com/takodotid/circuit/issues/460)).

    When a person typed this config, the tunnel transmitted the traffic with a route to the interface, and did not get the SSH traffic. However, a problem occurred if the router exported `/ip ipsec` after its last start. A group that was bound to its interface after that export got all packets, which included the management traffic of the router. Circuit exports the config of the router before each plan. The group of a second XFRM interface got all packets, also without an export.

    7.25.2 is the newest release in the `stable` and `testing` channels. 7.26beta7 had the same problem. Thus the tunnel must wait for a RouterOS release that fixes the two problems. A group must stay bound to its interface after an export, and a second group must also stay bound.

- **258.** This decision replaces the statement in decision 161 that RouterOS rejects `vlan_translation`. The bridge of RouterOS does not change VLAN IDs. Thus Circuit translates the VLAN of a port with a VLAN interface on that port. The VLAN interface has the VLAN ID that is on the cable. This interface is an untagged bridge port in the translated VLAN ([#407](https://github.com/takodotid/circuit/issues/407)).

    The CPU switches the traffic of the port, `hw=no`, because a VLAN interface gets only the traffic that comes to the CPU. The VLAN interface also sends tagged BPDUs, and `stp: false` does not stop them. Thus Circuit rejects `vlan_translation` together with `switching.stp`. Circuit also rejects `vlan_translation` on a LAG, and together with a switch rule, because there is no test of these configs. A switch rule matches the VLAN ID that is on the cable.

    The test was on RouterOS CHR in CI. The port also had a native VLAN, and a VLAN that the trunk did not change.

- **267.** On RouterOS, Circuit writes the `stp: false` of a port as an edge port without discovery, `edge=yes`. The MikroTik manual states that such a port sends no BPDUs and ignores the BPDUs that it gets. Before this decision, Circuit wrote bridge filter rules that discard BPDUs, but these rules do not stop the BPDUs of the bridge. The plan removes those rules ([#440](https://github.com/takodotid/circuit/issues/440)).

    The test was on RouterOS CHR in CI. The neighbor on that port got no BPDU, and the neighbor on a different port got BPDUs. The router ignored the better priority of the first neighbor. A second plan was empty.

- **268.** On RouterOS, Circuit writes the `stp: { edge: true }` of a port as an edge port with discovery, `edge=yes-discover`. This is the edge port of IEEE 802.1Q. It forwards immediately and sends BPDUs, and the first BPDU that it gets makes it a non-edge port ([#443](https://github.com/takodotid/circuit/issues/443)).

    Before this decision, Circuit wrote `edge=yes`. With that setting, a port sends no BPDUs and ignores the BPDUs that it gets, as with `stp: false` (decision 267). The plan changes the previous setting.

    The test was on RouterOS CHR in CI. On the link to a host, the port forwarded 250 ms after it came up, and the host got BPDUs from it. A port without `edge` did not forward immediately. The BPDUs of a better root made the port the root port, and an alternate port in a loop. When the port also had BPDU guard, the first BPDU disabled it. Each second plan was empty.

- **269.** On VRP, Circuit binds a port or a LAG to its hosts in three parts. This is experimental ([#412](https://github.com/takodotid/circuit/issues/412)).
    - The MAC address of each host is static, `mac-address static`. The port does not learn other MAC addresses, `mac-address learning disable action discard`. Thus it accepts frames only from those MAC addresses.
    - Each IPv4 address has a binding to its MAC address, port, and VLAN, `user-bind static`. IP source guard uses these bindings, `ip source check user-bind enable`. A prefix has one binding for each address, with a maximum of 256.
    - An ACL6 with the name `bound-<port>` accepts the IPv6 sources that the hosts can send from. Then it denies all other IPv6 traffic.

    V200R005 has no IPv6 source guard. Thus the ACL6 connects an IPv6 address to the port, not to a MAC address. Circuit thus rejects IPv6 addresses on a port that has more than one host. A port with a binding does not accept `mac_limit`, or an `ingress_acl` with IPv6 rules.

    A CE6855 committed the binding with `commit trial` and printed it, but no packet went through the port. It is not known if IP source guard accepts DHCP from `0.0.0.0`.

- **270.** On VRP, Circuit writes `arp anti-attack check user-bind enable` for ARP inspection. It writes the line in the view of each VLAN of `switching.vlans`, because a CE6855 on V200R005 has no such setting for a port. The switch compares an ARP packet with the data from DHCP snooping and with the bindings of `bound_to` ports ([#412](https://github.com/takodotid/circuit/issues/412)).

    The Huawei guide for the S-series states that the switch forwards ARP from a trusted interface without a check. The example in the CloudEngine guide shows the same, but does not state it. Thus the switch does not check ARP on `dhcp_trusted` ports. ARP inspection is experimental. The switch committed it with `commit trial` and printed it, but no ARP packet went through a port.

- **271.** On VRP, a private VLAN is the MUX VLAN of Huawei ([#412](https://github.com/takodotid/circuit/issues/412)). The primary VLAN has `mux-vlan`. It has the isolated VLAN as `subordinate separate`, and the communities as `subordinate group`. Each access port and LAG of the primary VLAN or a secondary VLAN has `port mux-vlan enable vlan <its VLAN>`. Circuit rejects a private VLAN together with:
    - A trunk. In the Huawei guide, a trunk between switches must also contain each secondary VLAN. In the language, a trunk of the primary VLAN does not show those secondary VLANs.
    - A MAC limit on a port of the private VLAN. The Huawei guide states that the private VLAN then does not work correctly.
    - A port with `bound_to`, because the switch does not accept a static MAC address there.
    - ARP inspection, because the switch does not accept a VLAN with ARP inspection in a MUX VLAN.

    A plan first removes the ports from a MUX VLAN, then the subordinate VLANs, and then the remaining config. Private VLANs are experimental. The switch committed them with `commit trial` and printed them, but no packet went through a port.

- **285.** On VRP, `routing.mpls` is LDP for IPv4 on VLAN interfaces ([#414](https://github.com/takodotid/circuit/issues/414)). Circuit writes `mpls lsr-id`, `mpls` with `lsp-trigger all`, and `mpls ldp`. On each LDP interface, it writes `mpls` and `mpls ldp`. For each target, it writes `mpls ldp remote-peer <address>` with `remote-ip`.

    By default, VRP gives labels only to host routes, but LDP in Circuit gives a label to each route of the IGP. Thus the switch gives a label to all routes, which include the route of its management network.

    An export policy is a prefix list, `circuit-ldp-<policy>`. The list has an entry for each prefix that the rules match, in the sequence of the rules. `outbound peer all` uses the list. For the policy of one neighbor, the line has the LSR ID of that neighbor.

    A CE6855 on V200R005 committed it with `commit trial`, and the plan after that was empty. No LDP session came up, thus MPLS is experimental on VRP. Circuit rejects the functions that the switch rejected or does not have:
    - LDP for IPv6
    - Import policies (`inbound peer`)
    - A policy for all neighbors together with a policy for some neighbors
    - RSVP-TE and the traffic engineering of OSPF
    - Pseudowires and VPLS.

    Circuit also rejects L3VPN, because the Huawei guide states that a CloudEngine switch cannot be a PE. Before a session can transmit `vpnv4`, the switch also shows a question about a reset of the session. The test replied no. Circuit also rejects MPLS together with a private VLAN. The Huawei guide states that MPLS does not work together with a MUX VLAN, although the switch committed the two settings.

- **275.** This decision is about switching on Raisecom ROS ([#417](https://github.com/takodotid/circuit/issues/417)). The `vlan_translation` of a port is `switchport vlan-mapping both outer <from> translate <to>`. Its `tpid: "0x88a8"` is `tpid 88a8`. Circuit writes the TPID on ports, because the guide sets a TPID only on a port.

    A hardware ACL is an extended IPv4 list and an extended IPv6 list. The IPv4 numbers start at 2001, and the IPv6 numbers start at 7001. The number comes from the position of the ACL in `switching.acls`. The lists have the name of the ACL with `-v4` and `-v6`, because two lists cannot have the same name. These rules apply to the lists:
    - A rule matches one TCP or UDP port. Thus Circuit rejects a range of ports.
    - Circuit does not write a rule that has the same match as a rule before it, because the switch rejects that rule.
    - The last rule of each list accepts all the remaining traffic, as on all platforms. It is not known if the firmware accepts traffic that no rule matches.
    - Circuit binds a list to a switched port. It does not bind a list to a LAG member, a routed port, or a port with `ethertypes`.

    A private VLAN has the structure from the guide. It has a line for each primary VLAN and isolated VLAN, one line for all communities, and a line for their association. A host port is in its secondary VLAN. A promiscuous port is an access port, or a trunk that maps the secondary VLANs of the primary VLAN. Private VLANs are experimental, because no frame went through them. It is not known if an isolated host can connect through a trunk.

    ARP inspection is `ip arp-inspection dhcp-snooping` for the full switch. The plan sends this line after the trusted ports. Each port with `dhcp_trusted` has `ip arp-inspection trust`. ARP inspection is experimental, because the test only parsed its switch-wide line.

    The plan removes a VLAN after it removes the ports of the VLAN. For a private VLAN, the plan first removes the private VLAN lines. IP source guard is one setting for the full switch, thus Circuit rejects `bound_to`. Raisecom ROS has no RA guard, no bridge interface, and no VLAN interface on an inner VLAN. The test used ports of tako-mmr-01 that were not in service. Circuit applied, read, changed, and removed each setting, and the plan was empty each time.

- **276.** This decision is about services and management on Raisecom ROS ([#419](https://github.com/takodotid/circuit/issues/419)).
    - Circuit sets users at the `#` prompt, as it sets the hostname, because configuration mode rejects them. `no username` removes a user that is not in the config.
    - Circuit also sets the privileged password at the `#` prompt, as in the guide. There is no test of this on a switch in service.
    - A trap receiver is `snmp-server host` with a user of version 3, `authpriv`, or with a community of version 2c. The read redacts the community, because the switch prints it in clear text.
    - A DHCP server is a pool with the same name, and `ip dhcp server` on its VLAN interface. Its reservations are static bindings. The switch rejects a change of the pool while the pool has a binding. Thus the plan removes the bindings before the change, and adds them again after the change.
    - A DHCP relay is `ip dhcp relay` and the target servers on its VLAN interface. After these lines, the plan sends the `ip dhcp relay` of the switch, and Option 82.

    The DHCP server and the DHCP relay are experimental. No client sent a request for an address, and the test only parsed the switch-wide line of the relay.

    ROS 6.5.2 has no sFlow, NetFlow, or IPFIX, no ICMP probe, no web server, and no certificate store. Its interfaces contain only IPv4. Thus Circuit rejects `flow_export`, `probes`, `http`, `https`, `system.certificates`, and `dhcpv6_server`, and gives the cause for each. The API of ROS is NETCONF over SSH, which Circuit does not manage at this time.

    Circuit continues to reject SSH keys and logins through servers. One setting selects password or key logins for all users. A different setting selects local users or servers for all login methods. There is no test of these two settings on a switch in service. Circuit does not have QoS and `circuit bgp` on this platform at this time.

    The test was on tako-mmr-01. It had trap receivers with documentation addresses, a pool on a test VLAN interface, and a test user. Circuit applied, read, changed, and removed each of them, and the plan was empty each time. The test did not use `write`.

- **277.** This decision is about BGP, route policies, and IS-IS on Raisecom ROS ([#418](https://github.com/takodotid/circuit/issues/418)). It replaces the statement in decision 254 that Circuit does not have them.

    BGP is one `router bgp` block for IPv4 in the `main` table. Circuit writes each session in full, with `send-community standard` and its policies as route-maps. If a session has no policy, it has `circuit-reject-all`, as on VRP (decision 157). If the AS of a session changes, the plan removes the session and writes it again, because the switch rejects a new AS.

    A policy is a route-map with an entry for each rule. Circuit replaces each call with the rules of the policy that it calls. These rules apply to policies:
    - A rule must have `then`, because the switch has no `continue`.
    - A prefix set is a prefix list of its IPv4 prefixes, each with all the more-specific prefixes in it.
    - BGP transmits only IPv4 routes, thus a policy gets no IPv6 route. Circuit rejects a rule that matches only IPv6.
    - The switch does not keep a range of lengths on `0.0.0.0/0`. Thus Circuit writes a `prefix_length` match on `0.0.0.0/1` and `128.0.0.0/1`.
    - A community match is a list for each value, `circuit-<asn>-<value>`.
    - AS matches are AS path lists with the numbers 1 to 500, in the sequence in which the policies use them.
    - Circuit rejects a name of a route-map or a prefix list that is longer than the 20 characters of the switch.

    IS-IS is `router isis 1` for IPv4, with one HMAC-MD5 key for the two levels. A blackhole static route goes to `null 0`. The plan removes a routing process after its interfaces do not use it. It removes a route-map or a list after no config uses it. Circuit rejects graceful restart, because ROS 6.5.2 sets only its timers.

    tako-mmr-01 (RAX721, ROS 6.5.2) accepted each of these settings from the plans of Circuit, a change to each, and their removal. Each plan after that was empty. The test was for one process at a time, with five minutes between the tests, and the switch did not restart.

    No session and no adjacency came up. Thus BGP, its policies, and the IS-IS leak into level 1 are experimental. `circuit bgp` and the health check after `apply` are also experimental. They read `show ip bgp summary`, and saw only idle sessions.

- **278.** If the config does not contain an API, the API must be off, because a device has only the config of its file. On Raisecom ROS, the API is NETCONF over SSH on port 830. It is `management.native_protocol`, as on Junos ([#419](https://github.com/takodotid/circuit/issues/419)).

    ROS 6.5.2 has no line that disables NETCONF. Configuration mode accepts `netconf enable` with no word after it, and rejects `netconf disable` and `no netconf`. At the `#` prompt, `netconf` accepts only a word in `auto-w`. Thus tako-mmr-01 replies to NETCONF with all configs. Circuit cannot disable it, and the Platforms page states this.

- **286.** `switching.reserved_vlans` is a range of VLAN IDs that a device keeps for its internal use. It is `{ min, max }`, and the range includes the two values, as `PortRange` does. `validate` rejects a VLAN of `switching.vlans` in the range. Circuit does not add the range ([#439](https://github.com/takodotid/circuit/issues/439)).

    VRP needs a VLAN of such a range for each routed port. Thus, without the range, Circuit rejects a routed port on VRP and tells the user to write the range. Arista EOS (`vlan internal order`) and Cisco IOS also keep VLANs for routed ports. RouterOS, Junos, FortiOS, and Raisecom ROS route a port without a range, and their documentation has no such setting. Thus Circuit rejects the range on these platforms.

- **287.** On VRP, Circuit writes `switching.reserved_vlans` as `vlan reserved for main-interface <min> to <max>`. It writes a port with addresses as a routed port ([#439](https://github.com/takodotid/circuit/issues/439)). The port has `undo portswitch`, and then the same settings as a VLAN interface:
    - Its description, VRF, addresses, and uRPF
    - Router advertisements, VRRP, and the DHCP relay and servers
    - OSPF, IS-IS, and LDP.

    A BGP session can start from a routed port, and a static route can go through it. A routed LAG or a sub-interface is not available on VRP at this time.

    A CE6855 gives each routed port a VLAN of the range. The range must have a minimum of two VLANs, from 2 to 4063. The switch keeps a range while a routed port uses it. Thus Circuit rejects:
    - A routed port without the range
    - More routed ports than the number of VLANs in the range
    - A range that the switch does not accept
    - Layer 2 settings on a routed port.

    A plan first removes the ports that use a VRF or a range, and then the VRF or the range. If the range changes while a port that uses it stays routed, the plan stops.

    tako-mmr-02 (CE6855, V200R005C00SPC800) committed a routed port with `commit trial`, in the `main` table and in a VRF. The port was not in service. The plan after each commit was empty. In a candidate, the switch accepted a change, the change of a switched port into a routed port, and the removal. The plan against the candidate was empty.

    On a routed port, sFlow, uRPF, rate limits, and LDP are experimental, as they are on VLAN interfaces and ports.

- **289.** This decision adds policing with two rates, and the owner approved it ([#436](https://github.com/takodotid/circuit/issues/436)). The `input` or `output` of a rate limit accepts the two-rate three-color marker of RFC 2698, color-blind. The names are from the `two-rate-three-color` policer of OpenConfig: `{ cir, bc, pir, be, exceed: { dscp } }`.
    - Traffic at or below `cir` does not change.
    - Traffic between `cir` and `pir` gets `exceed.dscp`.
    - The device discards traffic above `pir`.

    All fields are mandatory. RFC 2698 uses the two bursts, in bytes, and in it the `pir` is not less than the `cir`. The `rate` of an ACL rule stays one rate.

    No platform has this policer at this time:
    - RouterOS has no policer with two rates.
    - The two-rate policer of a QFX5100 sets a loss priority. Only a rewrite rule changes that priority into a DSCP, and the rule applies to all packets of a class.
    - The shaper of a FortiGate marks by the rate that it measures, without a burst.
    - The CAR of a CE6855 with two rates gives a service class and a color to the traffic above the rate. It rejects a DSCP for that traffic.
    - Circuit does not have it on Raisecom ROS at this time.

- **290.** This decision adds trust for each port, and the owner approved it ([#436](https://github.com/takodotid/circuit/issues/436)). It changes how `qos.classes` classifies packets in decisions 172 and 196. A port, a LAG, or a VLAN interface has `qos_trust`. This field lists the marks of an input packet that select its class: `["dscp"]`, `["pcp"]`, or the two, with the DSCP first. If the field is missing or empty, the port trusts no mark.

    A packet gets the first class that applies, in this sequence:
    1. The class that a marking rule gives it
    2. If its port trusts the DSCP, the class that contains the DSCP with which the packet goes out
    3. If its port trusts the PCP, the class that contains the PCP with which the packet came in
    4. `default_class`.

    A marking rule gives its `class`. If it has no `class`, it gives the class that contains the DSCP that it writes. The trust of the port does not change this. Decisions 224, 226, and 230 set the class of a written DSCP before this decision.

    Trust selects only the class. A packet goes out with the DSCP and PCP with which it came in, unless a marking rule writes them. This agrees with RFC 2474, section 3. In that RFC, a node that does not use the DSCP of a packet forwards the packet as Default. It does not change the DSCP. Only `qos.marking` writes the DSCP and PCP again.

    Packets that the device sends do not come in on a port, thus trust does not change their class. If classes contain DSCPs or PCPs that no port or interface trusts, `validate` shows a warning. It does not add a value. Raisecom ROS has no classes, thus Circuit rejects `qos_trust` there.

- **291.** On RouterOS, decision 290 uses the mangle table. Before the marking rules, the forward chain marks each routed packet with the trust of its in-interface: `qos-trust-dscp`, `qos-trust-pcp`, or `qos-trust-dscp-pcp`. It marks all other routed packets `qos-trust-none`, with `packet-mark=no-mark`. Thus an interface that is not in the config, such as a PPPoE session, trusts no mark.

    The class of a marking rule replaces the mark. If a rule writes a DSCP that a class contains, the rule marks that class. The postrouting chain of each scheduler sends `qos-trust-none` to the queue of the default class. It classifies by DSCP only `packet-mark=!qos-trust-pcp`, and by PCP only `packet-mark=!qos-trust-dscp`. A packet that the router sends has no mark, and the router classifies it by its DSCP and PCP, as before.

    Circuit rejects trust on a switched port, because a routed packet comes in through the VLAN interface. The test was on RouterOS CHR in CI, on a VLAN interface, a routed port, and a LAG:
    - Without trust, a packet with EF and PCP 5 went into the default class.
    - Where the port trusted the DSCP, EF went into the voice class.
    - Where the port trusted the PCP, PCP 5 went into the voice class.
    - A marking rule that wrote EF put a packet from a port without trust into the voice class.
    - A ping with EF from the router went into the voice class.

- **292.** On Junos, decision 290 uses classifiers. If a port or a LAG trusts the mark that the classes list, it has the classifiers `circuit` of decision 223. That mark is the DSCP, or the PCP for classes by PCP. All other ports and LAGs have `circuit-untrusted`. These two classifiers put all code points of the DSCP and of the PCP in the default class.

    Without a classifier, a QFX5100 port has a default classifier. The Juniper pages about these classifiers state that the default trusts the DSCP on a routed port and the 802.1p bits on a trunk. An IRB interface does not accept a classifier, thus Circuit rejects trust on a VLAN interface.

    This is experimental. On a QFX5100 on 21.4R3-S8.5, `commit check` accepted it in a private candidate, and the test did not commit it.

- **293.** On FortiOS, decision 290 uses the shaping policies of the classes. The policy of each DSCP matches sessions from the interfaces that trust the DSCP, `srcintf`. If no interface trusts the DSCP, Circuit writes no policy. FortiOS 6.2 does not match a PCP, thus Circuit rejects trust in the PCP.

    This is experimental. A FG-3700D on 6.2.2 accepted such a policy in a test VDOM, but in the test no session got a class from it.

- **294.** On VRP, decision 290 uses DiffServ domains. If a port trusts the mark that the classes list, it has the domain `circuit` of decision 230. All other ports have `circuit-untrusted`. This domain trusts the PCP, as a port does by default, and puts all PCPs in queue 0, the queue of the default class. The two domains keep the PCP with which a packet came in.

    A VLAN interface does not accept a domain, thus Circuit rejects trust there. A CE6855 on V200R005 committed the two domains with `commit trial` on a port that was not in service. It printed `trust flag: dscp` with `circuit`, then `outer 8021p` with `circuit-untrusted`, and `phb marking dscp: disable` each time. The plan after each commit was empty, other than for the ports of the owner, which the test did not change. No packet went through the port. Thus trust on VRP is experimental, the same as the classes of decision 230.

- **299.** This decision is about classes and trust on Raisecom ROS ([#419](https://github.com/takodotid/circuit/issues/419)). It replaces the statement in decision 290 that Raisecom ROS has no classes and that Circuit rejects `qos_trust` there. Circuit rejects the remaining parts of QoS and gives the cause. This replaces the statements in decisions 159, 172, 194, 196, and 289 that Raisecom ROS does not have them.

    A RAX721 port gives each packet that comes in a local priority from 0 to 7, which is its queue. Thus a device accepts 8 classes. `default_class` uses queue 0. The other classes use queue 1 and up, in the sequence of `qos.classes`, as on VRP (decision 230).

    The switch classifies packets by the DSCP with two DSCP maps. Map 1 puts each DSCP into the queue of its class, and map 2 puts all DSCPs into queue 0. A port that trusts the DSCP has map 1. All other ports have map 2, because a routed port does not accept trust in its port priority. A switched port trusts the PCP by default, thus Circuit writes `mls qos trust dscp` there.

    A map cannot change while a port uses it. Thus the plan first removes the map from each port, and binds the map again after the change.

    Circuit rejects these parts of QoS:
    - Classes by PCP, because no line on a port accepts a PCP map
    - Classes together with a LAG, because no LAG accepted them
    - Schedulers, because ROS 6.5.2 has no queue scheduler to set, only a profile that shapes each queue
    - Marking, because a traffic policy on a port also marks the traffic that the port bridges
    - Two rates, because the policers of the switch write no DSCP on the traffic above the rate.

    No line enables QoS for the full switch, and Circuit sends none. The test of the two maps was on ports of tako-mmr-01 that were not in service. The switch accepted the maps from the plans of Circuit, then a change, and then their removal. Each plan after that was empty, other than for the ports in service. No packet went through these ports, thus classes and trust are experimental.

- **300.** The `role` of a user sets which actions the user can do. A role is the same on all platforms, and the owner made this decision ([#467](https://github.com/takodotid/circuit/issues/467)). `management` sets which services are available, as before.
    - `read-only` reads the configuration and the state of the device. It also runs ping and traceroute, which change no config.
    - `operator` also changes the configuration and reboots the device.
    - `read-only` and `operator` do not see secrets, manage users, change their password, or capture traffic.
    - `admin` can do all actions.

    The RouterOS groups `read` and `write` also reboot, see secrets, capture traffic, change their password, and use RoMON. Thus Circuit writes a RouterOS group for each of these two roles that a user or `aaa.remote_role` uses:
    - `circuit-read-only` has the policies `local`, `telnet`, `ssh`, `winbox`, `web`, `api`, `rest-api`, `read`, and `test`.
    - `circuit-operator` also has `write` and `reboot`.
    - Each group denies all other policies with `!`, because a `set` changes only the policies that it contains.
    - `admin` keeps `full`.

    `exclude-groups` contains the three groups of RouterOS and the groups of Circuit. A user cannot remove or rename the three groups of RouterOS. Thus Circuit resets a change to one of them, as it resets all settings. The users of a project move to the new groups on its next plan.

    The test was on RouterOS CHR in CI. Users in `read` and `write` moved to the groups of Circuit, and the plan after that was empty. The router rejected a reboot, `/password`, a write, and the packet sniffer from a read-only user. That user saw the RADIUS key as `*****` in `/export show-sensitive`, and ran ping and traceroute. An operator changed the config of the router and rebooted it. The router did not let the operator use users, groups, `/password`, or the RADIUS key.

    Junos, FortiOS, and VRP keep their previous roles, which give more or less access than these roles. The platform reference lists the differences, from the documentation of the vendors.

- **311.** On Junos, Circuit writes a login class for each role of decision 300 that a user or `aaa.remote_role` uses. This is equivalent to the groups on RouterOS ([#484](https://github.com/takodotid/circuit/issues/484)). The Junos class `read-only` does not have ping or traceroute. The Junos class `operator` does not change the configuration and does not reboot. However, it clears state, restarts processes, and opens SSH and Telnet to other hosts.

    The classes of Circuit have these permissions:
    - `circuit-read-only` has `view`, `view-configuration`, and `trace`, which monitors interfaces with `monitor interface`.
    - `circuit-operator` also has `configure` and all `-control` permissions other than two. These two are `admin-control`, which contains the users, and `secret-control`, which contains the secrets.
    - `allow-configuration` gives `circuit-operator` the login message, which is in the same part of the configuration as the users.
    - `admin` keeps `super-user`.

    The Juniper permission `network` also opens SSH and Telnet, and `maintenance` also starts a shell. Thus Circuit does not use these permissions. `allow-commands` lets the two classes run only ping and traceroute, and also lets an operator run `request system reboot`.

    The permissions of the two classes also give commands that change the device or connect to other hosts. `deny-commands` removes these commands from the two classes: `clear`, `file`, the operational `load` and `save`, `monitor traffic`, `op`, `request`, and `test`. For example, `test interface restart-auto-negotiation` is available with only `view`. A longer permitted command has precedence, thus the operator keeps only `request system reboot`.

    `deny-configuration` hides `snmp community` and `snmp trap-group` from the two classes, because a user without the `secret` permission sees the name of a community. The two classes do not open SSH or Telnet to other hosts, which is more strict than decision 300. Circuit resets a manual change to a class. The users of a project move to the new classes on its next plan.

    The test was on a QFX5100 on 21.4R3-S8.5, with a test user of each class. The test used `commit confirmed 3`, and then the switch restored the previous config. The results were:
    - The two users ran ping and traceroute. They saw all passwords, keys, and SSH keys as `SECRET-DATA`, and saw no community.
    - The switch rejected `ssh`, `telnet`, `monitor traffic`, `start shell`, the denied commands, and SFTP from the two users.
    - The switch rejected `configure` from the read-only user.
    - The operator changed, in a candidate, the login message and each part of the configuration that Circuit writes.
    - The operator set an OSPF key that they could not see. Of the `request` commands, the switch showed the operator only `request system reboot`.
    - The switch did not let the operator change users, their password, the password of root, or a user in `groups`.
    - The switch also did not let the operator use the RADIUS secret, communities, `system scripts`, `event-options`, or `rollback 1`.
    - The two users could not read the log files. `show log messages` printed `could not open`.

    The test did not reboot the switch. The completion of the CLI and `show cli authorization` showed that the operator could run the reboot command.

- **313.** On VRP, the roles of decision 300 use command levels for the full switch, and the owner made this decision ([#486](https://github.com/takodotid/circuit/issues/486)). This replaces, for VRP, the statement in decision 300 that VRP keeps its previous roles. `read-only` stays level 1 and `operator` stays level 2. When a user or `aaa.remote_role` uses one of these roles, Circuit writes `command-privilege` lines:
    - Level 1 gets `display current-configuration`, `display saved-configuration`, `display configuration commit list`, `display logbuffer`, and `display trapbuffer`, because read-only reads the configuration and the state of the device.
    - Level 2 gets `reboot`.
    - Level 3 gets `telnet` and `stelnet` in the user view, and `stelnet` in the system view.
    - Level 3 also gets `local-user change-password`, which the switch opens to levels 1 and 2.

    Packet capture, SFTP, SCP, FTP, TFTP, and the users are at level 3 by default, thus Circuit writes no line for them. If there are only admins, Circuit writes no line. If the device has a level that is not in the config, Circuit removes that level with `undo command-privilege view <view> <command>`. The command then has the default level of the switch again.

    The test was on tako-mmr-02, a CE6855 on V200R005C00SPC800, with `commit trial`. The switch printed each line as Circuit sends it, and the plan after that was empty. The saved configuration, the commits, and the logs showed no secret in clear text. The logs contain no commands, and print the user name of a failed login as `**`. The saved configuration shows the same hashes and ciphers as the active configuration.

    The results for each user were:
    - A read-only user showed the configuration, the saved configuration, the commits, and the two logs, and ran ping and traceroute.
    - The switch did not let the read-only user run `system-view`, Telnet, STelnet, a change of their password, or packet capture. The message was "No permission to run the command" each time.
    - An operator also put configuration into a candidate and ran `commit`.
    - The switch did not let the operator run `aaa`, Telnet, STelnet, SFTP, SCP, a change of their password, or packet capture.

    The test did not run `reboot`. In the configuration that the switch printed, `reboot` is at level 2. The platform reference contains the remaining differences, such as keys that the switch shows as reversible ciphers.

- **303.** The `protocol` of a rule is a name. If the language has no name for a protocol, the value is its number in the IANA list, from 0 to 255 ([#470](https://github.com/takodotid/circuit/issues/470)).

    There is only one method to write each protocol. If a number has a name, `validate` rejects the number and shows which name to write. This includes 58, which is `icmp` in an IPv6 rule. A rule can have ports only with `tcp` and `udp`.

    A platform writes a number as the device prints it. If the device has a name for the protocol, the platform writes that name. Circuit rejects protocol 0 on RouterOS, VRP, and FortiOS, because these devices read it as all protocols. The custom service of FortiOS also does not accept 255.

- **312.** On FortiOS, Circuit writes the roles of decision 300 with the permissions that 6.2 has ([#485](https://github.com/takodotid/circuit/issues/485)). This replaces, for FortiOS, the statement in decision 300 that FortiOS keeps its previous roles. The profiles `circuit-read-only` and `circuit-operator` divide `sysgrp` and `netgrp` into parts:
    - The two profiles read the administrators (`admin`).
    - The two profiles do not have `packet-capture` or `mnt`, which controls the backup and the restore of the configuration.
    - Read-only reads all other groups and parts.
    - An operator writes all other groups and parts. This includes the `cfg` of `sysgrp`, which contains `execute reboot`.

    In multi-VDOM mode, each profile has `scope global`. A profile of one VDOM has no access to the global settings or to the other VDOMs. Its users could not log in through the management VDOM (`invalid user name`). Thus, before this decision, the read-only and operator users of a management VDOM could not log in. In single-VDOM mode, Circuit writes no scope, as before, and there is no test of this on a device.

    If 6.2 cannot prevent an action, the documentation states this, and Circuit does not reject the role. Thus a network keeps its roles. These actions stay available:
    - The two profiles see each secret that they read as an `ENC` value. When `private-data-encryption` is off, a key that is part of FortiOS encrypts that value (FG-IR-19-007 of Fortinet).
    - The two profiles can run `execute ssh` and `execute telnet`, because 6.2.2 has no permission for them.
    - An operator can run the packet sniffer, which is a part of `fwgrp` at `read-write`. `fwgrp custom` stops the sniffer, but it also stops changes to IP pools, shapers, and traffic classes. Thus the operator keeps the full `fwgrp`.

    The test was on a FG-3700D on 6.2.2, in multi-VDOM mode. Test administrators of the two profiles logged in through SSH and the management VDOM. The results were:
    - Read-only read the global settings and the settings of a VDOM, and ran ping and traceroute.
    - The device rejected all `config` commands from read-only, which included `config system admin` for the password of the user. It also rejected the sniffer and `diagnose sys session`.
    - An operator wrote and deleted an address and a static route of a VDOM.
    - The device rejected `config system admin`, `config system accprofile`, and `diagnose sys session` from the operator.
    - `execute ?` showed `reboot` to the operator and not to read-only. The test did not reboot the device.

    A profile from before this decision accepted the new settings without a replacement. It accepted its scope while an administrator used it. `show` printed the profiles as Circuit rendered them.

- **317.** On EOS, the roles of decision 300 are roles that Circuit writes, and the owner made this decision. Circuit does not use the built-in `network-operator`, because it also reloads the switch and shows the secrets. When a user or `aaa.remote_role` uses one of the roles, Circuit writes `circuit-read-only` and `circuit-operator`. It also writes `aaa authorization commands all default local` and `aaa authorization serial-console`.
    - Read-only runs ping, traceroute, and `show` with filters that only print. It runs `show running-config sanitized`, but it sees no other configuration and no secret.
    - An operator also configures, saves, and reloads. An operator does not change a user, a role, an AAA server, or the enable password.

- **315.** On EOS, a VLAN is its number and its name, which is the key in `switching.vlans`. It has no description. Circuit does not write the `description` of a VLAN there, the same as on Raisecom ROS and FortiOS. The owner made this decision. Thus a project can write a VLAN one time in full for all platforms.

- **327.** A project adds a hardware model in `models` of `circuit()`, by platform and by name, and the owner made this decision. A user with a new model of a supported OS then does not wait for a release. The model has `ports`, `spelling`, `switch_chip`, and `serial_console`, and its types reach `model` and the port names of each device.
    - Models of one OS can be very different, such as a CRS and a CCR. Thus the model tells its switch chip, and the platform decides from the chip which functions the hardware has. On RouterOS, the data of the chips comes from the MikroTik manual. A function that the chip does not have is an error. A chip that Circuit does not know makes the function experimental.
    - A model cannot replace a model that Circuit has. Two networks of a project can have the same model only with the same data.
    - `limits` is not in the language, because its values come from tests on a real device.
- **328.** `circuit learn` reads the hardware of a new device, and adds its model to `circuit.ts` after a question. The owner made this decision. The command runs only commands that read, does not save the password, and does not use an AI agent. It works with each platform of Circuit, and finds the OS of the device.
    - The class of a port is the maximum speed that the device supports on it. If two types of port have the same speed, or if the device does not show the speed, the class has the name of its type, such as `sfp` or `mgmt`.
    - The command connects through SSH or through a serial console, because a new router can have no IP address. If the router asks for a new password at the first login, the command does not set one: the project controls the users.
    - If the router does not show a clear answer, the command stops, and the user writes the model manually. Circuit does not guess.
- **330.** A project can have its own adapter, `adapter({...})` in `adapters` of `circuit()`, for an OS that Circuit does not have. The owner made this decision. The user does not wait for a release, and a good adapter can later go into Circuit.
    - An adapter can add keys to the language, always below the name of its platform. A text shows the type of each key, such as `{ domain: "number" }`. The TypeScript types and the checks of `circuit validate` come from this one source.
    - The adapter is data and the function `render`. Circuit opens the session, compares the two configs, and removes the secrets from the output. Thus an adapter cannot skip a check.
    - A field that `render` does not read is an error, because a setting in the file must be on the device.
    - Circuit removes a line of the device only if the adapter knows the line. A line that the adapter does not know stops the plan. With `--experimental`, Circuit continues and keeps the line.
    - The adapter gives the commands of `circuit apply` as data: `enter`, `leave`, `save`, and a `rollback` with `arm` and `disarm`. The device starts the rollback itself, because Circuit cannot connect after an incorrect change. Without a `rollback`, `circuit apply` needs `--experimental`.
    - The serial console (`cli.console`) and the command for all permissions (`cli.enable`) are optional patterns. Circuit sends the passwords itself, and the adapter does not get them. At the end of a session, Circuit logs out of the console, because the next person at the port must not have its permissions.
    - A part with the keys of an adapter is `as64500.part("device", { ... })`. The function `part` does not know the adapters, because it has no network. A key that is not in the types must stay an error.

- **331.** For an OS that Circuit does not have, `circuit learn` makes the start of an adapter, and can start the AI agent of the user. The owner made this decision. The user can thus use Circuit with a new device without a release.
    - Circuit has no API key and connects to no AI service. It does not give the password of the device to the agent. It does not ask for an approval of each command of the agent, because the agent has its own permissions.
    - The commands for an unknown OS are a list in Circuit, and all of them only read. Circuit removes the secrets with general patterns, which can also remove other text. They cannot find all secrets, thus the user must read the output first.
    - The output is in `.circuit/cache/`, which git ignores. The agent tests the adapter with `circuit diff --file`, without a connection to the device.
    - `circuit share-adapter` only writes the text of an issue. The user sends it, because Circuit cannot find the private data of a network.

- **332.** `system.unsupported_transceivers: { licensee, key }` is the license that lets a switch use the optics of other vendors ([#566](https://github.com/takodotid/circuit/issues/566)). EOS writes `service unsupported-transceiver`. The name is from that command, because network engineers know it from Arista and Cisco. The two values are secrets, and the owner made this decision. Each company gets its key from Arista, thus Circuit does not include a key. Without the field, an apply removes the key from the switch, as it removes all other config that is not in the file. The other platforms reject the field.

## BGP communities

- **18.** If the community scheme has no `asn`, its `asn` is that of the network. A project writes sites one time, in `circuit()`. `learned_at_site` adds a tag with the number of the site. Each option is an object with a `description`, and there is also `custom_descriptions`. There is no `requests` block.
- **29.** Communities have `learned_from_group` and `do_not_announce_to_as`. A `_group` option needs `groups`, and `learned_at_site` needs a site with a number. A neighbor or a neighbor group has one `communities` block. An import ignores a request unless its policy tells it to obey the request.
- **39.** Requests about one AS (do not announce, prepend) are available to upstreams, exchanges, and peers, and not between customers. Customers share one export policy. A special customer has a different policy.
- **50.** The routes of a customer get no `learned_from_as` tag, thus customers share one import policy.
- **157.** On VRP, all BGP sessions send communities, `peer <address> advertise-community`. RouterOS, Junos, and FortiOS do this without a setting. Without the setting, the switch sends no communities, thus an export policy that sets a community has no effect.

## A project's files

- **3.** A project has `circuit.ts`, `sites/`, and `tenants/`. There are no rules for the other files.
- **15.** The key of a part is the hostname. A device file contains the `name` of the device.
- **16.** A file has only globals with a clear purpose. First write each value in its device. Then select the values to share.
- **46.** The file of a device contains the VLANs of the device. Circuit gets no config from a site. In `circuit()`, a site is only its name, number, and description.
- **47.** A device gets a VLAN in full from its site file. The site file gives a name to each fact that the devices of the site share. The description of a linked port is `<far device> <far port>`. A project does not write defaults: no `routing_table: "main"`, no `distance: 1`, no BGP `asn`.
- **60.** A project merges full tenants, `merge([terramix, elemech])`, with one name for each tenant.
- **61.** A project writes the secrets of a tenant in the data of the tenant. It does not derive them from the name of the tenant.
- **67.** A person manually writes the addresses, VLAN IDs, and ports of each tenant. A project does not derive them from a number.
- **68.** A person manually writes the names of a tenant (VLANs, interfaces, sets, DHCP server) in its data. Thus a text search finds them.
- **69.** A device lists its sources in `include`, immediately after `name`: `include: [tenants.parts]`.

## The `circuit` command

- **27.** `circuit fmt` is part of Circuit. It runs the Prettier that Circuit contains, with the style from the `.editorconfig` of the project. It adds no style rules.
- **73.** One shell command installs Circuit, and then starts a project. There is no `circuit init`. In a folder without a project, `circuit` shows a question about a new project.
- **74.** `circuit` without a command opens a menu. You can also run a command without the menu, such as `circuit validate`. The menu has these groups, and then `update`:
    - Core: `validate`, `diff`, `apply`
    - Utilities: `exec`, `bgp`, `access-console`, `studio`, `rename`, `fmt`
    - Secrets: `secrets`.
- **75.** There are no snapshots. `diff` and `apply` read the live device. While Circuit is connected, it compares LLDP with `link`.
- **76.** `apply` shows the changes and then a question, and the default answer is no. `--confirm` sends the changes without a question. There is no `build` command, because `apply` shows the plan.
- **79.** A git hook in `.circuit/hooks` stops a commit if a secrets file contains a secret in clear text. It also stops a commit if the project does not validate. It accepts a 1Password reference. There is no `circuit commit`, because users commit with VS Code.
- **80.** A full install pins Circuit as a package in the project (Bun at this time, and Node in a newer version). The `circuit` command then runs the version of the project.
- **83.** Circuit installs as an app. On Windows, Circuit is in `%LOCALAPPDATA%\Programs\Circuit`, on PATH, and in Settings > Apps. On other systems, it is in `~/.local/bin`.

    If you run the install command again, it updates Circuit. If the folder contains a project, it also prepares that project without questions. `circuit uninstall` removes Circuit, and does not remove a project. In a full install, the installed `circuit` runs the version that the project pins (80).

- **85.** `circuit secrets` replaces `circuit env` (`circuit secret` continues to work).
- **86.** `circuit migrate` writes a 0.x project again as a v1 project. It also shows the parts that it did not move.
- **96.** `.circuit/version` replaces `.circuit/VERSION`. It is in lowercase, as `.circuit/secrets` is.
- **97.** `circuit update` shows the last five versions that are newer than the installed version, in the same major version. The newest version is at the top, and the list also has the option Stay. It does not show a version with an advisory. If an advisory applies to the installed version, the list does not have Stay (102). `--confirm` selects the newest version. `circuit update <version>` uses that version, which can also be older. There is no command to select a version, because `update` does that function. `circuit upgrade` is the same command.
- **99.** Circuit keeps a record of the projects that used it (`~/.circuit/projects.json`). If no project in that record pins a version in `~/.circuit/versions`, Circuit removes that version. If a project uses the version of the app, an update of the app first keeps a copy of that version. Thus the project does not download it again.
- **100.** The installed `circuit` is the manager. It reads `.circuit/version`, and starts that version with the same arguments. Thus the version of the manager has no effect on a project. Outside a project, the manager makes a project and updates itself. CI runs old versions of a project with the newest manager.

    The manager does not update automatically. If a release has a problem, an automatic update gives it to all users before the maintainers can correct it. After a command, the manager shows one question: update, remind me tomorrow, remind me in a week, or do not ask again. If the user does not update, each command shows one line. There is no question in CI or without a terminal, and the question does not come before the command, because an `apply` can be urgent.

- **101.** All commands in a project use the version in `.circuit/version`. If that version is not on the computer, Circuit downloads it without a question.
- **324.** A new release does not make a user update a project. If a project uses an older version, Circuit shows a message after the output of the command, as `pnpm` does. The message gives the two versions, the address of the changes, and `circuit update`. It is not a question, and Circuit does not show it in CI. For a version with a security problem, decision 102 applies.
- **329.** Circuit offers a release 24 hours after npm publishes it, as `pnpm` does with `minimumReleaseAge`. A version that is 24 hours old or more is the recommended version, and the newest version is the latest version. The owner selected the two names. A user who writes the version, or `circuit update --latest`, gets a version immediately. If the version of the user has a security problem, and only a new release corrects it, the release does not wait. Circuit does not offer a version above the tag `latest` of npm, thus the maintainers can stop a release.
- **165.** A package, such as a package for Homebrew or Arch Linux, installs the same release binary. It also installs a marker, `<prefix>/share/circuit/package-manager`. The marker contains the command that updates the package, and then the command that removes it.

    With the marker, Circuit only checks if there is a newer version. `circuit update --app` and `circuit uninstall` show that command and change no files. Circuit does not contain the name of a package manager.

- **149.** `circuit nat lookup <address> [port]` gives the answer for an abuse report ([#227](https://github.com/takodotid/circuit/issues/227)). It uses only the config, not a device, with the mapping of decision 147:
    - A pool address and a port give the subscriber.
    - A subscriber gives its pool address and ports.
    - A pool address without a port gives all subscribers that share it (a maximum of 64 in text). This is for a report that has no port.

    For a previous day, the answer is correct only with the config of that day. Thus a person first gets the commit of that day from git. The command shows an error and exits with 1 in these conditions:
    - The port is below 1024.
    - The port is after the last block.
    - The address is in no pool.

    The command ignores a rule that `validate` rejects. Circuit does not log translations.

- **150.** `circuit addresses` counts these addresses as address space in use, each with a label that shows its device ([#226](https://github.com/takodotid/circuit/issues/226)):
    - The `to_pool` of a source NAT, and the `if.src` of its subscribers
    - The `pool` and the `local_address` of a PPPoE server.

    A pool that is not a prefix is a range. The smallest prefix that contains the range gives its position in an address space. If the two ends of a range are in one segment, the command counts the range as an address in use in that segment. If not, it counts the range as a block. A rule without a pool, such as masquerade, uses no address space. The command continues to ignore a DHCP pool that is not in a segment.

- **106.** Utilities also has `communities` (`--format nlnog`, `alice`, or `json`) and `addresses`. `sync` will come as #170 recommends. There is no `refresh`, because `diff` and `apply` download the prefix sets of a registry each time. They plan these sets the same as all other lists. We removed `wireguard` and `graph`.
- **307.** `circuit exec --vdom <name>` and `--global` run read-only commands in a FortiOS VDOM or in `config global`. Circuit goes into that context, and goes out of it after the commands. Circuit applies the same read-only check to these commands as at the top level ([#473](https://github.com/takodotid/circuit/issues/473)).

    Circuit goes into a VDOM only if `diagnose sys vd list` shows its name, because `edit` creates a VDOM if the name is not there. On other platforms, and on a FortiOS without `system.vdoms` in its config, Circuit rejects the two options before it connects.

- **114.** `--experimental` accepts a feature that Circuit has from public documentation, without a test on a real device. The option stays until Circuit can run tests on emulated devices (containerlab, [#178](https://github.com/takodotid/circuit/issues/178)).
- **232.** Circuit checks the SSH host key of each device, and of the jump host of a console. The check is the same as `StrictHostKeyChecking accept-new` of OpenSSH. That is the industry standard, and Ansible also uses `known_hosts` by default. There is no setting or flag for the check.

    Circuit reads `~/.ssh/known_hosts` and `/etc/ssh/ssh_known_hosts`. It reads names in clear text, hashed names, `[host]:port`, `*`, `?`, `!`, and `@revoked`, but not `@cert-authority`.
    - If a host is not known, Circuit accepts it. It adds the key to `~/.ssh/known_hosts` and shows a line about this.
    - If a key does not match the known keys of the host, Circuit rejects it before it sends a password or a key. The error gives the file, the line, the two fingerprints, and the `ssh-keygen -R` command.
    - For a known host, Circuit offers only the known key types that its platform accepts. OpenSSH only prefers them. If there is no such type, Circuit rejects the host.

- **314.** On Arista EOS, an apply replaces the full configuration. A configuration session starts from the factory default (`rollback clean-config`), gets the render, and commits with `commit timer`. A new login confirms the commit, and then `write memory` saves it. Thus an apply does not undo the lines one at a time, and the switch runs only the render. The plan continues to show only the lines that are different.
- **316.** On Arista EOS, Circuit writes config for the multi-agent routing model, and the owner made this decision. EVPN runs only with that model. The model is the default from EOS `4.30.1F`, and the only model from `4.32.0F`. A switch changes its model only at a reload. Thus, if a different model is active, an apply stops and shows how to change the model.

## Secrets

- **92.** Circuit keeps secrets without dotenvx. The secrets file of a network contains `NAME="value"` lines, with names that a person can read.

    Each value is AES-256-GCM. The key comes from one password through scrypt, and the encryption binds the name to the value. The file is in git. There is only one password, and no key pair.

- **93.** The secrets file is `.circuit/secrets`, or the file that `circuit({ secrets: { file } })` gives. For example, a lab network can have a secrets file with a different password. The password is not in `circuit.ts`.
- **94.** The password comes from one of three sources:
    - `CIRCUIT_SECRETS_PASSWORD` in the environment
    - `CIRCUIT_SECRETS_PASSWORD="op://..."` in the secrets file
    - The user, who types it when Circuit shows a prompt.

    The first `circuit secrets` tells the user to select a password. If the user types no password, Circuit makes one and shows it one time.

- **95.** `circuit secrets` without a command, in a terminal, decrypts all secrets and opens them in a text editor. The editor is part of Circuit, and is almost the same as `nano`. Ctrl+S saves the secrets encrypted, and Esc or Ctrl+X closes the editor. A value that did not change keeps its encryption. Circuit does not write values to disk in clear text.
- **105.** Circuit keeps secrets in memory only after the user agrees: for 10 minutes, 30 minutes, or 24 hours, and not longer. They are in the memory of a small Circuit process, and not in a file. The process replies only to a program that has its token. `circuit secrets forget` removes them.

    The question shows a warning. All programs that the user runs can get the secrets, and Circuit keeps the secrets available while 1Password is locked.

- **128.** All output of Circuit, and all answers of Studio, show each secret of 6 characters or more as `<redacted>`. This includes text that a device sends back. Circuit does not redact a shorter secret, because that also redacts usual words and numbers. The interactive `access-console` shows the output of the device without changes ([#259](https://github.com/takodotid/circuit/issues/259)).

## Studio

- **81.** Studio is a Vue 3 app that Vite builds, and the binary contains it. Cytoscape shows its graph. There are no snapshots (75). Thus the page of a device reads the device only when the user selects "Read the device", as `circuit diff` does. It keeps no data.
- **82.** The Secrets page of Studio shows how each secrets file keeps each value. To see the values, a person types the password of the file. The browser decrypts the values, and does not send or keep the password. The server does not send a value in clear text. Studio reads a device only when the password comes from 1Password or the environment, and does not read a device on a server.
- **115.** The paths of the pages of Studio have no `#`. For example, a path is `/secrets`, not `#secrets`.
- **322.** The drawing of a device looks like the real device. It has the real shape, the position of each port, the color of the chassis, and the logo of the vendor. The data comes from a published source, or from a photo of the device that the owner gives. If no source shows a part, a color, or a logo, the drawing does not have it. A device without a known model has the cobalt color of Circuit.
- **333.** The name of a port in a project, and its socket in the drawing of the device, have the number that the real device shows. Thus the persons at the rack and the persons who operate the device remotely use the same number. For example, the first port of a QFX5100 is `0` in the drawing, `sfp-0` in Circuit, and `xe-0/0/0` on the device. If the device shows a word at the socket, such as `C0` or `SFP+`, the drawing shows that word. If the device shows only a symbol at its management port, the drawing shows `MGMT`. If the commands of the device have different numbers from its front, the name has the number of the front. For example, socket 25 of a RAX721 is `sfp-25` in Circuit and `twenty-fivegige 1/2/1` on the device.
- **334.** The port names of four models changed in version 1.14, and not in a new major version. The owner made this decision, because the next major version is for much larger changes. An old name can select a different port without an error, thus no command reads a project from before 1.14 until the user agrees. Circuit changes the files, and first makes sure that each name selects the same port as before. The check is in the new version, because `circuit update` runs the code of the old version, and a full install does not use `circuit update`. The file `.circuit/port-numbers` records that a project has the new names.
- **335.** The name of a port has its type and its number: `rj45`, `sfp`, `qsfp`, `qsfpdd`, `osfp`, or `mgmt` for a management port. It does not have the speed, because one port can have more than one speed, and the speed changes with the optic. Variants of a cage, such as SFP+ and SFP28, have one type, because the same socket accepts them. Management ports have their own type, because their numbers can be the same as the numbers of other ports. The speeds are data of the model (`speeds`), from a published source. The drawing shows all of them, and the checks use the highest speed. The names of all models changed in version 1.15 with the procedure of decision 334. An old name is an error in the new version, and cannot select a different port.
- **336.** A cable to equipment that is not in the project is `link: { outside: "Example ISP" }`. The name is free text, and ports with the same name go to the same equipment. Circuit does not check the far end, because the project has no data about it. Only LLDP can show that the cable goes to a device of the project. Studio shows this equipment on the Cables layer and the VLANs layer, and the user can hide it ([#580](https://github.com/takodotid/circuit/issues/580)). NetBox gets no cable, because a cable there has two ends.

    If the description of a port gives a port of a different device, but the port has no `link`, Circuit shows a warning. Without the `link`, Circuit cannot compare the two ends, and Studio shows no cable. The Cables layer has the devices without a cable in a group with a title, and the number of ports without a `link`.

- **337.** The two ends of a `link` have the same VLANs, with two exceptions. Each exception applies only if no traffic can go to an incorrect VLAN ([#579](https://github.com/takodotid/circuit/issues/579)):
    - One end cannot have a `native_vlan`, because its platform rejects this field there. Then the other end can have one, if no other port, LAG, or interface of its device uses this VLAN. Such a native VLAN is the setup that the check `native_vlans_are_dead_ends` requires.
    - One end is an access port, and the other end is a port with an address. The two ends send only untagged frames.
- **338.** Studio shows a feature that is not tested on a real device as a warning, without an option. `--experimental` protects a device from an untested command, and Studio does not change a device ([#581](https://github.com/takodotid/circuit/issues/581)).

## Releases

- **84.** Versions come from the dist-tags of npm: `latest` is stable, `rc` is a release candidate, and `latest-<major>.<minor>` is a backport (103). A stable release builds the site again. A release candidate or a backport does not. An update stays in its major version.
- **102.** A GitHub security advisory on the repository marks a version that has a security problem. This applies to all severities. Circuit reads the advisories with a minimum of 2 minutes between reads. If an advisory applies to the version of a project or of the manager, no command runs until the user changes that version. Circuit always offers the nearest newer version without the problem, and also an older one. If there is no version without the problem, Circuit shows a warning and runs the command, because the user must be able to operate the network.
- **103.** A backport is a stable version that is before the npm `latest` of its major version. It has the dist-tag `latest-<major>.<minor>`, as npm has `latest-6`. GitHub does not show it as Latest, and it does not build the site again.
- **104.** An Ed25519 release key, the secret `RELEASE_SIGNING_KEY`, signs the `SHA256SUMS` of each release. Circuit installs a binary only with a signature from a key that Circuit contains. The install commands verify `SHA256SUMS.sshsig` with `ssh-keygen`.

## This repo

- **91.** Prettier formats the repo of Circuit (`prettier.config.mjs`). `circuit fmt` formats a project, with the style from its `.editorconfig`.
- **107.** The instructions for agents are in `AGENTS.md`, the `agents.md` standard. There is no `CLAUDE.md`. A folder with special rules, such as `src/platforms/` or `docs/`, has a separate `AGENTS.md`.
- **108.** Tools check the rules of the repo, because a text alone does not stop an error. The pre-commit hook, CI, and a Claude Code Stop hook run these tools with `scripts/check.ts`:
    - Oxlint with type-aware rules (code, and deprecated APIs)
    - `scripts/text/` (Simplified Technical English and comments)
    - Vale (the vocabulary and the style of the docs)
    - knip (code that is not used)
    - `test/repo.test.ts` (the rules of this repo).
- **109.** Commit messages use the imperative mood: `fix(cli): keep remembered secrets for 24 hours`.
- **110.** The docs have five parts: Get started, Write a project, Run it, Integrations, and Reference. The Academy is not one of these parts.
- **113.** The feature matrix in the docs shows the features that Circuit has. If we plan to add a missing feature, the feature has a GitHub issue, which lists the options of each vendor. There is no other coverage file.
- **118.** The decisions are in `DECISIONS.md` at the root of the repo, not on the docs site. There is no `design/` folder.
- **319.** All text in the repo is in Simplified Technical English. This includes the website, the messages of Circuit and of its installers, comments, test titles, and the steps of the workflows, but not the lessons of the Academy. `bun run lint:text` gives each file a score, and the minimum is 90%. A caution that does not start with its command is always an error. `commitlint` gives each commit message a score, and the minimum is 80%, because a message has only some sentences. The score is the part of the sentences without an error that the tool can find.

    The rules for sentences come from ASD-STE100 Issue 9. The vocabulary is less strict, thus Circuit does not claim to obey the official dictionary. The verbs that engineers use, such as `check`, `test`, `run`, and `fix`, are correct. A verb does not become a noun: write "checks the project", not "does a check of the project". ASD has the copyright of the dictionary, thus `scripts/text/words/` has only the words that this repo uses.

- **320.** A rule of this repo is a lint rule, a type, or a test. A document contains a rule only if no program can check it. No comment disables a check. If a check and the code do not agree, correct one of them.
- **321.** A comment is one short sentence above a declaration, and it tells the purpose of the code. A function has no comment in its body. A file has a maximum of one comment for each 50 lines. The documentation of the fields in `src/config/` is not a comment, because users read it. A fact about a device or a different system goes in `TRAPS.md`.
- **323.** The tests run a minimum of 95% of the lines and 90% of the functions of each TypeScript file in `src/`. `bun run test` measures each file and shows the lines that no test runs. The limit is not 100%, because some lines run only on Windows, or only after an error of the file system. Bun does not measure a Vue component.
- **325.** `scripts/check.ts` runs the checks of the repo at the same time, and then the tests. The memory of the computer sets the number of checks, because each check uses approximately 0.5 GB. It keeps the state of the files for each check that passed. If the files, the packages, and Bun are the same, it does not run that check again. In CI, it always runs all checks.

    When a pull request passed with the same files, the push to `main` does not run the checks again. A new commit on a pull request stops the previous run.

- **326.** The website and the README show a platform that is coming soon only if it has an issue. The platform is not in the language until its adapter is there.
