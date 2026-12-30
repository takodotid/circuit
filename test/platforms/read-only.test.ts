// `circuit exec` never sends a `?` where a script's `?` is run.

import { expect, test } from "bun:test";
import { Platforms } from "../../src/platforms";

/** Each platform's commands that only read, and some that change something or print a secret. */
const cases: Record<string, { reads: string[]; refused: string[] }> = {
    routeros: {
        reads: [
            "/ip route print where dst-address=0.0.0.0/0",
            "/interface monitor-traffic sfp28-1 once",
            "/ping 192.0.2.1 count=5",
            "/tool torch interface=sfp28-1 duration=10",
            "/tool sniffer quick interface=sfp28-1 duration=5",
            "/export terse",
            ":put [/system resource get version]",
            ":foreach i in=[/interface find] do={ :put [/interface get $i name] }",
        ],
        refused: [
            "/ip address add address=192.0.2.1/24 interface=ether1",
            "/interface set sfp28-1 disabled=yes",
            "/export file=everything",
            "/export show-sensitive",
            "/system reboot",
            "/ip route print; /ip route remove 0",
            "/system script run cleanup",
        ],
    },
    vrp: {
        reads: ["display version", "display interface brief"],
        refused: ["display ?", "display interface ?", "system-view", "undo info-center enable", "save"],
    },
    "raisecom-ros": {
        reads: ["show version", "show interface port 1"],
        refused: ["show ?", "config", "write", "no interface port 1"],
    },
    junos: {
        reads: [
            "show route 192.0.2.0/24",
            "show interfaces terse",
            'request pfe execute target fpc0 command "show sfp list"',
            'request pfe execute target fpc10 command "show ala88e1111 1 register all"',
            'request pfe execute target fpc0 command "show sfp list" | no-more',
            'request pfe execute target fpc0 command "show sfp list" | match SFP-T | no-more',
        ],
        refused: ["configure", "request system reboot", "clear bgp neighbor all"],
    },
    fortios: {
        reads: [
            "get system status",
            "show system interface",
            "diagnose sys session filter dst 192.0.2.1",
            "diagnose sys session list",
            "diagnose hardware deviceinfo nic port1",
            "diagnose npu np6 anomaly-drop-all 0",
            "execute ping 192.0.2.1",
        ],
        refused: ["diagnose sys session clear", "execute reboot", "config system global", "diagnose debug enable"],
    },
    eos: {
        reads: ["show version", "show running-config | section interface Ethernet1/1", "show interfaces status | include connected"],
        refused: [
            "show ?",
            "configure",
            "reload",
            "write memory",
            "show running-config | redirect flash:copy",
            "show version > flash:copy",
        ],
    },
};

test("every platform has a list of commands that only read", () => {
    expect(Object.keys(cases).sort()).toEqual(Platforms.names().sort());
});

for (const [name, { reads, refused }] of Object.entries(cases)) {
    test(`${name} takes commands that only read and refuses the rest`, () => {
        const platform = Platforms.get(name);

        expect(reads.filter((command) => !platform.readOnly(command))).toEqual([]);
        expect(refused.filter((command) => platform.readOnly(command))).toEqual([]);
    });
}

/** Each breaks the one form Circuit takes, `request pfe execute target fpc0 command "show ..."`, in its own way. */
const pfeRefused: Record<string, string[]> = {
    "another inner command": [
        'request pfe execute target fpc0 command "set sfp 1 laser off"',
        'request pfe execute target fpc0 command "test sfp 1"',
        'request pfe execute target fpc0 command "clear sfp 1"',
        'request pfe execute target fpc0 command "debug sfp"',
        'request pfe execute target fpc0 command "reboot"',
        'request pfe execute target fpc0 command "showset sfp 1"',
        'request pfe execute target fpc0 command "show-set sfp 1"',
        'request pfe execute target fpc0 command "show"',
        'request pfe execute target fpc0 command ""',
    ],
    "a second inner command": [
        'request pfe execute target fpc0 command "show sfp list; set sfp 1 laser off"',
        'request pfe execute target fpc0 command "show sfp list;set sfp 1 laser off"',
        'request pfe execute target fpc0 command "show sfp list & set sfp 1 laser off"',
        'request pfe execute target fpc0 command "show sfp list && set sfp 1 laser off"',
        'request pfe execute target fpc0 command "show sfp list | set sfp 1 laser off"',
        'request pfe execute target fpc0 command "show sfp list\nset sfp 1 laser off"',
        'request pfe execute target fpc0 command "show sfp list\rset sfp 1 laser off"',
        'request pfe execute target fpc0 command "show sfp `reboot`"',
        'request pfe execute target fpc0 command "show sfp $(reboot)"',
        'request pfe execute target fpc0 command "show sfp $1"',
        'request pfe execute target fpc0 command "show sfp list > /var/tmp/sfp"',
        'request pfe execute target fpc0 command "show sfp ?"',
    ],
    "quotes and backslashes": [
        'request pfe execute target fpc0 command "show sfp list" "set sfp 1 laser off"',
        'request pfe execute target fpc0 command "show sfp list" command "set sfp 1 laser off"',
        'request pfe execute target fpc0 command "show sfp "list""',
        'request pfe execute target fpc0 command "show sfp \\" ; set sfp 1 laser off"',
        'request pfe execute target fpc0 command "show sfp \\n set sfp 1 laser off"',
        "request pfe execute target fpc0 command 'show sfp list'",
        "request pfe execute target fpc0 command \"show sfp 'list'\"",
        "request pfe execute target fpc0 command show sfp list",
        'request pfe execute target fpc0 command "show sfp list',
        "request pfe execute target fpc0 command “show sfp list”",
    ],
    "something after the command": [
        'request pfe execute target fpc0 command "show sfp list"; request system reboot',
        'request pfe execute target fpc0 command "show sfp list" ; request system reboot',
        'request pfe execute target fpc0 command "show sfp list" & request system reboot',
        'request pfe execute target fpc0 command "show sfp list"\nrequest system reboot',
        'request pfe execute target fpc0 command "show sfp list"\n',
        'request pfe execute target fpc0 command "show sfp list" target fpc1',
        'request pfe execute target fpc0 command "show sfp list" | save /var/tmp/sfp',
        'request pfe execute target fpc0 command "show sfp list" | append /var/tmp/sfp',
        'request pfe execute target fpc0 command "show sfp list" | tee /var/tmp/sfp',
        'request pfe execute target fpc0 command "show sfp list" | request message user root',
        'request pfe execute target fpc0 command "show sfp list" | no-more | save /var/tmp/sfp',
        'request pfe execute target fpc0 command "show sfp list" | match SFP; request system reboot',
        'request pfe execute target fpc0 command "show sfp list" | match "SFP"',
        'request pfe execute target fpc0 command "show sfp list" |',
    ],
    "another target": [
        'request pfe execute target all command "show sfp list"',
        'request pfe execute target fpc command "show sfp list"',
        'request pfe execute target fpc0;fpc1 command "show sfp list"',
        'request pfe execute target fpc0,fpc1 command "show sfp list"',
        'request pfe execute target fpc100 command "show sfp list"',
        'request pfe execute target "fpc0" command "show sfp list"',
        'request pfe execute target scb0 command "show sfp list"',
        'request pfe execute command "show sfp list"',
        'request pfe execute command "show sfp list" target fpc0',
    ],
    "odd spacing and case": [
        ' request pfe execute target fpc0 command "show sfp list"',
        'request  pfe execute target fpc0 command "show sfp list"',
        'request pfe execute target fpc0 command " show sfp list"',
        'request pfe execute target fpc0 command "show  sfp list"',
        'request pfe execute target fpc0 command "show\tsfp list"',
        'request pfe execute target fpc0 command "show\u00a0sfp list"',
        'request pfe execute target fpc0 command "show sfp list "',
        'request pfe execute target fpc0 command "SHOW sfp list"',
        'request pfe execute target fpc0 command "Set sfp 1 laser off"',
        'REQUEST PFE EXECUTE TARGET FPC0 COMMAND "show sfp list"',
        'request pfe execute target FPC0 command "show sfp list"',
    ],
    abbreviations: [
        'request pfe execute target fpc0 command "sh sfp list"',
        'request pfe execute target fpc0 command "s sfp list"',
        'request pfe execute target fpc0 command "se sfp 1 laser off"',
        'req pfe execute target fpc0 command "show sfp list"',
        'request pfe exec target fpc0 command "show sfp list"',
        'request pfe execute tar fpc0 comm "show sfp list"',
    ],
    "another request": [
        "request pfe",
        "request pfe execute",
        "request pfe execute target fpc0",
        'request shell execute command "show sfp list"',
    ],
};

for (const [why, commands] of Object.entries(pfeRefused)) {
    test(`junos refuses a PFE command with ${why}`, () => {
        const platform = Platforms.get("junos");

        expect(commands.filter((command) => platform.readOnly(command))).toEqual([]);
    });
}
