import { bgp } from "./bgp";
import { policies } from "./policies";

export const frr = adapter({
    name: "frr",
    os: "FRRouting 8.4",
    models: {
        "Linux server": { ports: { "10g": 2 }, spelling: { "10g": "enp1s0f{n-1}" } },
    },
    keys: {
        "route_server_clients?": ["string"],
        "log?": { level: "errors|warnings|notifications|informational" },
    },

    cli: {
        prompt: /^([\w.-]+(\([\w-]+\))?# |[\w.-]+@[\w.-]+:\S*\$ )$/m,
        console: { login: /(?<!Last) login: $/, password: /Password: $/, logout: "exit" },
        identify: { command: 'vtysh -c "show version"', answer: /^FRRouting 8\.4/m },
        refused: /^(% |Failed |sudo: |.*: command not found)/m,
        read_only: /^vtysh -c "show [\w .:/-]+"$/,
    },
    read: 'vtysh -c "show running-config"',
    secrets: [/^neighbor \S+ password /],

    plan: {
        ignore: [
            /^(Building|Current) configuration/,
            /^frr (version|defaults) /,
            /^service integrated-vtysh-config$/,
            /^(exit|exit-address-family|end)$/,
            /^hostname /,
            /^no (ip|ipv6) forwarding$/,
        ],
        known: [
            /^log syslog /,
            /^interface /,
            /^(description|ip address|ipv6 address) /,
            /^router bgp /,
            /^bgp router-id /,
            /^no bgp default ipv4-unicast$/,
            /^neighbor \S+ (remote-as|description|password|activate|route-server-client|attribute-unchanged next-hop|route-map|maximum-prefix)/,
            /^address-family ipv[46] unicast$/,
            /^(ip|ipv6) prefix-list /,
            /^route-map /,
            /^match (ip|ipv6) address prefix-list /,
        ],
        replaces: [/^log syslog /, /^description /, /^bgp router-id /, /^neighbor \S+ (remote-as|description|password|maximum-prefix) /],
        undo: (line) => (/^neighbor \S+ password /.test(line) ? `no ${line.split(" ").slice(0, 3).join(" ")}` : undefined),
    },

    apply: {
        enter: ["vtysh", "configure terminal"],
        leave: ["end", "exit"],
        save: ['sudo vtysh -c "write memory"'],
        rollback: {
            arm: (minutes) => [
                `sudo systemd-run --unit=circuit-rollback --on-active=${minutes}m --timer-property=AccuracySec=1s systemctl restart frr`,
                'sudo vtysh -c "write memory"',
            ],
            disarm: ["sudo systemctl stop circuit-rollback.timer"],
        },
    },

    render: (device, { portName, secretText }) => {
        const ports = Object.entries(device.interfaces?.ethernet ?? {}).flatMap(([port, { description, addresses }]) => [
            `interface ${portName(port)}`,
            ...(description ? [` description ${description}`] : []),
            ...(addresses ?? [])
                .filter((address) => typeof address === "string")
                .map((address) => ` ${address.includes(":") ? "ipv6" : "ip"} address ${address}`),
            "exit",
        ]);

        return [
            ...(device.frr?.log ? [`log syslog ${device.frr.log.level}`] : []),
            ...ports,
            ...policies(device),
            ...bgp(device, device.frr?.route_server_clients ?? [], secretText),
        ].join("\n");
    },
});
