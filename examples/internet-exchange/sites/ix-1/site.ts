export const ix_1 = literal({
    timezone: "Asia/Singapore",
    management: "10.0.0.0/24",
    vlans: {
        mgmt: { id: 10, description: "Management, never on a member port" },
        peering: { id: 100, description: "Peering LAN" },
    },
    member_port: {
        access_vlan: "peering",
        stp: false,
        lldp: false,
        mac_limit: 1,
        ethertypes: ["ipv4", "arp", "ipv6"],
        storm_control: { broadcast: { percent: 1 }, multicast: { percent: 1 }, unknown_unicast: { percent: 1 } },
    },
});
