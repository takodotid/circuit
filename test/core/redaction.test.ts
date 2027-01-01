import { expect, test } from "bun:test";
import { Redaction } from "../../src/core/redaction";

const X = Redaction.SHOWN;

test.each([
    ["snmp-server community lab-ro ro", `snmp-server community ${X} ro`],
    ["username admin password 5 $5$LLJG$abc.def/xyz role network-admin", `username admin password 5 ${X} role ${X}`],
    ["snmp-server user nms v3 auth md5 0x12ab priv 0x34cd", `snmp-server user nms v3 auth md5 ${X} priv ${X}`],
    [" neighbor 192.0.2.1 password 7 0822455D0A16", ` neighbor 192.0.2.1 password 7 ${X}`],
    ["    key-string 7 072e1f4f", `    key-string 7 ${X}`],
    ['set system root-authentication encrypted-password "$6$abc$def"', `set system root-authentication encrypted-password "${X}"`],
    ['"api_token": "aaaa-bbbb",', `"api_token": "${X}",`],
    ["copy ftp://backup:lab-pass@192.0.2.9/config", `copy ftp://backup:${X}@192.0.2.9/config`],
    ["ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQC7", `ssh-rsa ${X}`],
    ["certificate self-signed 0123456789abcdef0123", `certificate self-signed ${X}`],
    ["ospf authentication-mode hmac cipher %^%#a,b;c%^%#", `ospf authentication-mode hmac cipher ${X},${X};${X}`],
    ["hostname my-login-sw", `hostname my-${X}-sw`],
    ["-----BEGIN PRIVATE KEY-----\nMIIabc\n-----END PRIVATE KEY-----\nend", `${X}\nend`],
])("the output %j has no secret", (line, shown) => {
    expect(Redaction.of(line, ["login", ""])).toBe(shown);
});

test.each([
    "interface Ethernet1/1",
    "  switchport trunk allowed vlan 10,20-30",
    "NXOS: version 9.3(5)",
    "mac address 0011.2233.4455",
    "service password-encryption",
    "router bgp 64500",
    "ip prefix-list transit seq 10 permit 198.51.100.0/24 le 32",
])("the output %j stays the same", (line) => {
    expect(Redaction.of(line, [])).toBe(line);
});
