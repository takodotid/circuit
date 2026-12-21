// `circuit exec` prints what a command answers. A device's stored credentials stay hidden there, as in a read.

import { expect, test } from "bun:test";
import { Platforms } from "../../src/platforms";

test("VRP hides a reversible cipher on any line, also one a read doesn't know", () => {
    const vrp = Platforms.get("vrp");
    const output = [
        " isis authentication-mode hmac-sha256 key-id 5 cipher %^%#Ab1;cD2%^%#",
        " area-authentication-mode md5 cipher %^%#Ef3:gH4%^%#",
        "Key: %^%#Ij5.kL6%^%#",
    ].join("\n");

    const shown = vrp.scrubOutput!(output);
    expect(shown).not.toContain("%^%#");
    expect(shown).toContain("key-id 5 cipher <redacted>");
});

test("Junos hides a $9$ cipher and an encrypted password", () => {
    const junos = Platforms.get("junos");
    const output = [
        'set system login user netops authentication encrypted-password "$6$salt$hash"',
        'set protocols isis level 2 authentication-key "$9$AbCdEf"',
    ].join("\n");

    const shown = junos.scrubOutput!(output);
    expect(shown).not.toContain("$9$AbCdEf");
    expect(shown).not.toContain("$6$salt$hash");
});

test("FortiOS hides an ENC cipher and a key, also one over several lines", () => {
    const fortios = Platforms.get("fortios");
    const output = [
        "    set password ENC SH2nlSm9QL9tapcHPXIqAXvX7vBJuuqu",
        '    set private-key "-----BEGIN ENCRYPTED PRIVATE KEY-----',
        "MIIFHzBJBgkqhkiG9w0BBQ0wPDAbBgkqhkiG9w0BBQwwDgQI",
        '-----END ENCRYPTED PRIVATE KEY-----"',
        "    set comments ENCRYPTED is not a cipher",
    ].join("\n");

    const shown = fortios.scrubOutput!(output);
    expect(shown).toContain("set password ENC <redacted>");
    expect(shown).not.toContain("SH2nlSm9QL9tapcHPXIqAXvX7vBJuuqu");
    expect(shown).not.toContain("MIIFHzBJBgkqhkiG9w0BBQ0wPDAbBgkqhkiG9w0BBQwwDgQI");
    expect(shown).toContain("set comments ENCRYPTED is not a cipher");
});

test("FortiOS hides an SNMP community's name, which is its password, and no other name", () => {
    const fortios = Platforms.get("fortios");
    const shown = [
        "config system snmp community",
        "    edit 1",
        '        set name "EXAMPLE-COMMUNITY"',
        "        config hosts",
        "            edit 1",
        "                set ip 192.0.2.10 255.255.255.255",
        "            next",
        "        end",
        '        set name "EXAMPLE-COMMUNITY"',
        "    next",
        "end",
        "config system interface",
        '    edit "port1"',
        '        set name "port1"',
    ].join("\n");

    expect(fortios.scrubOutput!(shown, "show system snmp community")).not.toContain("EXAMPLE-COMMUNITY");
    expect(fortios.scrubOutput!(shown, "show")).not.toContain("EXAMPLE-COMMUNITY");
    expect(fortios.scrubOutput!(shown, "show")).toContain('set name "port1"');

    const got = ["id                  : 1", "name                : EXAMPLE-COMMUNITY", "status              : enable"].join("\n");
    expect(fortios.scrubOutput!(got, "get system snmp community 1")).toBe(
        ["id                  : 1", "name                : <redacted>", "status              : enable"].join("\n")
    );
    expect(fortios.scrubOutput!("== [ 1 ]\nid: 1   name: EXAMPLE-COMMUNITY   ", "get system snmp community")).not.toContain("EXAMPLE");
    expect(fortios.scrubOutput!("name                : port1", "get system interface port1")).toContain("port1");
});

test("Raisecom ROS hides an SNMPv3 user's localized keys", () => {
    const raisecom = Platforms.get("raisecom-ros");
    const shown = raisecom.scrubOutput!("snmp-server user netops authkey sha 0a1b2c3d privkey  aes128 4e5f6a7b\n");
    expect(shown).not.toContain("0a1b2c3d");
    expect(shown).not.toContain("4e5f6a7b");
});

test("EOS hides each key the switch prints, and leaves a word such as password or key in free text", () => {
    const eos = Platforms.get("eos");
    // Each line with the secret it holds.
    const secrets = [
        ["username netops privilege 15 role network-admin secret sha512 $6$salt$hash", "$6$salt$hash"],
        ["enable password sha512 $6$enable$hash", "$6$enable$hash"],
        ["tacacs-server host 192.0.2.5 key 7 0207165218120E", "0207165218120E"],
        ["radius-server host 192.0.2.6 vrf mgmt auth-port 1645 key 7 0207165218120F", "0207165218120F"],
        ["ntp authentication-key 1 sha1 7 02071652181210", "02071652181210"],
        ["   ip ospf authentication-key 7 094F471A1A0A", "094F471A1A0A"],
        ["   ip ospf message-digest-key 1 md5 7 094F471A1A0B", "094F471A1A0B"],
        ["   isis authentication key 7 094F471A1A0C level-2", "094F471A1A0C"],
        ["   vrrp 1 peer authentication text Sup3rS3cret", "Sup3rS3cret"],
        ["   vrrp 2 peer authentication ietf-md5 key-string 7 070C285F4D06", "070C285F4D06"],
        ["   neighbor 192.0.2.1 password 7 0A1B2C3D", "0A1B2C3D"],
        ["snmp-server community lab-community ro", "lab-community"],
        ["snmp-server host 192.0.2.50 version 2c lab-traps", "lab-traps"],
        ["snmp-server user nms circuit v3 localized 80001234 auth sha256 0xaaaa priv aes 0xbbbb", "0xaaaa"],
    ] as const;
    const kept = [
        "username netops ssh-key ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIA alice key",
        "   description to the key server",
        "   neighbor 192.0.2.1 description password reset desk",
        "   10 remark the secret lab",
        "snmp-server location Rack 4, key room",
        "Your password and activity are logged.",
    ];

    const shown = eos.scrubOutput!([...secrets.map(([line]) => line), ...kept].join("\n"));
    for (const [, secret] of secrets) expect(shown).not.toContain(secret);
    expect(shown).toContain("   isis authentication key 7 <redacted> level-2\n");
    expect(shown).toContain("snmp-server community <redacted> ro\n");
    for (const line of kept) expect(shown).toContain(line);
});
