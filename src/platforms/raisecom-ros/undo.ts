import { RaisecomRosBgp } from "./bgp";
import { RaisecomRosIsis } from "./isis";
import { RaisecomRosQos } from "./qos";

export class RaisecomRosUndo {
    private static readonly OPPOSITES: [RegExp, string][] = [
        [/^mode manual$/, "mode lacp"],
        [/^ip ospf passive-interface enable$/, "ip ospf passive-interface disable"],
        [/^lldp disable$/, "lldp enable"],
        [/^spanning-tree disable$/, "spanning-tree enable"],
        [/^switchport mode (trunk|private-vlan (host|promiscuous))$/, "switchport mode access"],
        [/^telnet-server disable$/, "telnet-server enable"],
        [/^shutdown$/, "no shutdown"],
        [/^isis bfd enable$/, "isis bfd disable"],
        [/^spanning-tree rootguard enable$/, "spanning-tree rootguard disable"],
        [/^spanning-tree bpduguard enable$/, "spanning-tree bpduguard disable"],
        [/^spanning-tree edged-port force-(true|false)$/, "spanning-tree edged-port auto"],
        [/^storm-control mode pps$/, "storm-control mode kbps"],
    ];

    private static readonly BY_KEYWORD =
        /^(description|switchport access vlan|switchport trunk native vlan|switchport trunk allowed vlan|storm-control broadcast|storm-control dlf|rate-limit ingress|rate-limit egress|port-channel|ip vrf forwarding|ip urpf|ip ospf cost|ip ospf network|ip ospf hello-interval|ip ospf dead-interval|ip ospf priority|switchport port-security maximum|switchport private-vlan host-association|switchport private-vlan mapping|tpid|gateway|lease expired|mls qos trust|mls qos dscp-to-local-priority)\b/;

    static of(line: string, path: readonly string[] = []): string {
        for (const [pattern, opposite] of RaisecomRosUndo.OPPOSITES) if (pattern.test(line)) return opposite;
        if (path[0]?.startsWith("interface ") && line.startsWith("spanning-tree instance 0 priority "))
            return "no spanning-tree instance 0 priority";
        if (/^rule \d+/.test(line)) return `no ${line.split(" ").slice(0, 2).join(" ")}`;

        const routing = RaisecomRosBgp.undo(line, path) ?? RaisecomRosIsis.undo(line) ?? RaisecomRosQos.undo(line);
        if (routing) return routing;

        const vrrp = /^(no )?vrrp (\d+) (ip \S+|priority|timers advertise-interval|preempt)/.exec(line);
        if (vrrp) return vrrp[1] ? `vrrp ${vrrp[2]} preempt` : `no vrrp ${vrrp[2]} ${vrrp[3]}`;

        const toNull = /^(ip route (?:vrf \S+ )?\S+ \S+) null 0$/i.exec(line);
        if (toNull) return `no ${toNull[1]} null 0`;

        const route = /^(ip route (?:vrf \S+ )?\S+ \S+ \S+(?: (?!track )\S+ \S+)?)/.exec(line);
        if (route) return `no ${route[1]}`;

        const list = /^(access-list \d+) name /.exec(line);
        if (list) return `no ${list[1]}`;

        const byFirstVlan = /^(private-vlan association \d+|switchport vlan-mapping both outer \d+) /.exec(line);
        if (byFirstVlan) return `no ${byFirstVlan[1]}`;

        const bfdSession = /^bfd (\d+) bind /.exec(line);
        if (bfdSession) return `no bfd ${bfdSession[1]}`;

        const address = /^ip address (\S+) /.exec(line);
        if (address) return `no ip address ${address[1]}`;

        const ospfKey = /^(ip ospf authentication-key (?:md5 \d+|simple)) /.exec(line);
        if (ospfKey) return `no ${ospfKey[1]}`;

        const ospfProcess = /^router ospf (\d+)/.exec(line);
        if (ospfProcess) return `no router ospf ${ospfProcess[1]}`;

        const snmpUser = /^snmp-server user (\S+)/.exec(line);
        if (snmpUser) return `no snmp-server user ${snmpUser[1]}`;

        const snmpGroup = /^snmp-server group \S+ user (\S+) usm$/.exec(line);
        if (snmpGroup) return `no snmp-server group user ${snmpGroup[1]} usm`;

        const snmpAccess = /^snmp-server access (\S+) .* usm (\S+)$/.exec(line);
        if (snmpAccess) return `no snmp-server access ${snmpAccess[1]} usm ${snmpAccess[2]}`;

        const byAddress = /^(logging host|snmp-server host) (\S+)/.exec(line);
        if (byAddress) return `no ${byAddress[1]} ${byAddress[2]}`;

        const reservation = /^(ip dhcp static-bind \S+ \S+) /.exec(line);
        if (reservation) return `no ${reservation[1]}`;

        if (/^dns-server \S+ secondary$/.test(line)) return "no dns-server secondary";
        if (line.startsWith("dns-server ")) return "no dns-server";

        const keyword = RaisecomRosUndo.BY_KEYWORD.exec(line);
        if (keyword) return `no ${keyword[1]}`;

        return `no ${line}`;
    }
}
