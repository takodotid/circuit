const numbers = (count: number, first = 1) => Array.from({ length: count }, (_, index) => first + index);

/** The hardware of real devices, in the format of their CLI. */
export class DeviceOutputs {
    static vrp(model = "CE6855-48S6Q-HI", ports: readonly string[] = DeviceOutputs.vrpPorts()): Record<string, string> {
        const line = (name: string) => `${name.padEnd(26)} *down    down         0%     0%          0          0`;
        return {
            "display version": [
                "Huawei Versatile Routing Platform Software",
                "VRP (R) software, Version 8.180 (CE6855HI V200R005C00SPC800)",
                "Copyright (C) 2012-2018 Huawei Technologies Co., Ltd.",
                `HUAWEI ${model} uptime is 75 days, 19 hours, 37 minutes `,
                "Patch Version: V200R005SPH053",
            ].join("\n"),
            "screen-length 0 temporary": "",
            "display interface brief": [
                "PHY: Physical",
                "*down: administratively down",
                "InUti/OutUti: input utility rate/output utility rate",
                "Interface                  PHY      Protocol  InUti OutUti   inErrors  outErrors",
                ...[...ports, "MEth0/0/0", "NULL0", "Vlanif98"].map((name) => line(name)),
            ].join("\n"),
        };
    }

    static vrpPorts(): string[] {
        return [...numbers(48).map((n) => `10GE1/0/${n}`), ...numbers(6).map((n) => `40GE1/0/${n}`)];
    }

    static raisecom(ports: readonly string[] = DeviceOutputs.raisecomPorts()): Record<string, string> {
        return {
            "show version": [
                "Raisecom Operating System Software",
                "Product Name: RAX721-C-6C48",
                "Product Version: P300R003C00",
                "Software Version: 10.4.54_20250718(Compiled Jul 18 2025,18:53:28)",
                "ROS Version: 6.5.2_20250718",
            ].join("\n"),
            "terminal page-break disable": "",
            "show interface brief": [
                "Interface           Admin    Operate        Speed/Duplex     InUti    OutUti    InErrors   OutErrors Description",
                ...["NULL0", ...ports, "FE1/0/1", "VLAN99"].map((name) => `${name.padEnd(19)} DOWN     DOWN           --/--`),
            ].join("\n"),
        };
    }

    static raisecomPorts(): string[] {
        return [
            ...numbers(6).map((n) => `100GE1/1/${n}`),
            ...numbers(24).map((n) => `25GE1/2/${n}`),
            ...numbers(24).map((n) => `TGE1/3/${n}`),
        ];
    }

    static junos(changes: Readonly<Partial<{ release: string; cards: string; ports: readonly string[] }>> = {}): Record<string, string> {
        const ports = [
            "ge-0/0/1",
            "xe-0/0/2",
            "gr-0/0/0",
            "pfe-0/0/0",
            "et-0/0/48",
            "et-0/0/53",
            "ae1",
            "em0",
            "em0.0",
            "em1",
            "em2",
            "vme",
        ];
        return {
            "show version": [
                "localre:",
                "--------------------------------------------------------------------------",
                "Hostname: lab",
                "Model: qfx5100-48s-6q",
                `Junos: ${changes.release ?? "21.4R3-S8.5"}`,
            ].join("\n"),
            "show chassis hardware | no-more": [
                "Hardware inventory:",
                "Item             Version  Part number  Serial number     Description",
                "Chassis                                TA0000000000      QFX5100-48S-6Q",
                "Routing Engine 0          BUILTIN      BUILTIN           QFX Routing Engine",
                "FPC 0            REV 23   650-049938   TA0000000000      QFX5100-48S-6Q",
                "  CPU                     BUILTIN      BUILTIN           FPC CPU",
                changes.cards ?? "  PIC 0                   BUILTIN      BUILTIN           48x10G-6x40G",
                "    Xcvr 1       REV 01   740-013111   A000000000        SFP-T",
                "Power Supply 0   REV 04   740-041741   1GA00000000       JPSU-650W-AC-AFO",
            ].join("\n"),
            "show interfaces terse | no-more": [
                "Interface               Admin Link Proto    Local                 Remote",
                ...(changes.ports ?? ports).map((name) => `${name.padEnd(23)} up    up`),
            ].join("\n"),
        };
    }

    static fortios(
        changes: Readonly<Partial<{ release: string; vdoms: string; speeds: string; ports: readonly string[] }>> = {}
    ): Record<string, string> {
        const names = ["mgmt1", "mgmt2", "npu0_vlink0", "npu0_vlink1", ...numbers(32).map((n) => `port${n}`)];
        const speed = (n: number) => (n <= 4 ? "40G" : "10G");
        return {
            "get system status": [
                `Version: FortiGate-3700D v${changes.release ?? "6.2.2"},build1010,191008 (GA)`,
                "Hostname: lab",
                `Virtual domain configuration: ${changes.vdoms ?? "multiple"}`,
            ].join("\n"),
            "config global": "",
            "get system interface physical": [
                "== [onboard]",
                ...(changes.ports ?? names).flatMap((name) => [`\t==[${name}]`, "\t\tmode: static", "\t\tstatus: down", "\t\tspeed: n/a"]),
            ].join("\n"),
            "diagnose npu np6 port-list":
                changes.speeds ??
                [
                    "Chip   XAUI Ports            QSGMII Max   Cross-chip ",
                    "                                    Speed offloading ",
                    "------ ---- -------          ------ ----- ---------- ",
                    "np6_0  0    port26           NA     10G   Yes        ",
                    ...numbers(32)
                        .filter((n) => n !== 26)
                        .map((n) => `       0-3  ${`port${n}`.padEnd(16)} NA     ${speed(n)}   Yes        `),
                    "------ ---- -------          ------ ----- ----------",
                ].join("\n"),
            end: "",
        };
    }

    static eos(release = "4.29.7M", ports: readonly string[] = DeviceOutputs.eosPorts()): Record<string, string> {
        return {
            "show version": ["Arista DCS-7060CX-32S-R", "Hardware version: 12.00", "", `Software image version: ${release}`].join("\n"),
            "terminal length 0": "Pagination disabled.",
            "show inventory": [
                "System information",
                "  Model                    Description                                         ",
                "  ------------------------ ----------------------------------------------------",
                "  DCS-7060CX-32S           32x100GbE QSFP & 2xSFP+ switch                      ",
            ].join("\n"),
            "show interfaces status": [
                "Port       Name                   Status       Vlan     Duplex Speed  Type          Flags Encapsulation",
                ...ports,
                "Po1        to firewall            connected    trunk    full   160G   N/A                             ",
            ].join("\n"),
        };
    }

    static eosPorts(): string[] {
        const filled: Record<number, string> = { 2: "100G", 5: "40G", 6: "40G", 31: "40G", 32: "40G" };
        return [
            ...numbers(32).map((n) => DeviceOutputs.eosPort(`Et${n}/1`, filled[n] ?? "100G", filled[n] ? "40GBASE-CR4" : undefined)),
            ...numbers(2, 33).map((n) => DeviceOutputs.eosPort(`Et${n}`, "10G")),
            DeviceOutputs.eosPort("Ma1", "auto", "10/100/1000"),
        ];
    }

    static eosPort(name: string, speed: string, type = "Not Present"): string {
        return `${name.padEnd(10)} ${"".padEnd(22)} disabled     1        full   ${speed.padEnd(6)} ${type.padEnd(32)}`;
    }
}
