import { LineDiff } from "../line-diff";
import type { Dialect } from "../line-diff";
import type { ApplyOptions, Plan } from "../platform";
import { EosRender } from "./render";

export class EosPlan {
    private static readonly REPLACE = "The full configuration, in a session from the factory default";

    private static readonly FACTORY_LINES = ["no aaa root", "spanning-tree mode mstp", "no ip routing"];

    private static readonly BANNER = "banner login";

    private static readonly DIALECT: Dialect = {
        block: /$^/,
        indented: true,
        terminator: "!",
        ignore: (line) =>
            line.startsWith("!") ||
            line === "end" ||
            EosPlan.FACTORY_LINES.includes(line) ||
            line.startsWith("snmp-server engineID local "),
        undo: (line) => `no ${line}`,
        leave: "exit",
        canon: (line) =>
            line
                .replace(/ secret sha512 \S+$/, " secret sha512 <secret>")
                .replace(/^(enable password sha512) \S+$/, "$1 <secret>")
                .replace(/^(service unsupported-transceiver) \S.*$/, "$1 <secret>")
                .replace(/^snmp-server community \S+/, "snmp-server community <secret>")
                .replace(/^(snmp-server host \S+(?: vrf \S+)? version 2c) \S+/, "$1 <secret>")
                .replace(
                    /^(snmp-server user \S+ \S+ v3)(?: localized \S+)? auth (\S+) \S+ priv (\S+) \S+$/,
                    "$1 auth $2 <secret> priv $3 <secret>"
                )
                .replace(/^((?:tacacs|radius)-server host .*) key \d+ \S+$/, "$1 key <secret>")
                .replace(/^(ip ospf message-digest-key \d+ md5) \d+ \S+$/, "$1 <secret>")
                .replace(/^((?:isis )?authentication key) \d+ \S+/, "$1 <secret>")
                .replace(/^(neighbor \S+ password) (?:\d+ )?\S+$/, "$1 <secret>")
                .replace(
                    /^(switchport trunk allowed vlan) (\d[\d,-]*)$/,
                    (_, setting: string, list: string) => `${setting} ${EosPlan.ids(list)}`
                ),
    };

    private static ids(list: string): string {
        const ids = list.split(",").flatMap((run) => {
            const [first = 0, last = first] = run.split("-").map(Number);
            return Array.from({ length: last - first + 1 }, (_, offset) => first + offset);
        });
        return [...new Set(ids)].sort((a, b) => a - b).join(",");
    }

    static of(desired: string, current: string, options: Pick<ApplyOptions, "secrets">): Plan {
        const wanted = EosPlan.fold(desired);
        const compared = LineDiff.compare(wanted, EosPlan.fold(current), EosPlan.DIALECT);
        const groups = options.secrets ? LineDiff.withSecrets(compared, wanted, EosPlan.DIALECT) : compared;
        if (!groups.length) return { steps: [], problems: [] };

        const config = desired.split("\n").filter((line) => line !== "");
        const shown = groups.map((group) => ({
            title: group.path.join(" > ") || "(top level)",
            show: [...group.remove.map((line) => `- ${line}`), ...group.add.map((line) => `+ ${line}`)],
            send: [],
        }));

        return {
            steps: [
                ...shown,
                {
                    title: EosPlan.REPLACE,
                    show: [`= ${config.length} lines: a commit with a timer, a new login to confirm it, then a write`],
                    send: config,
                },
            ],
            problems: [],
        };
    }

    static configOf(plan: Plan): readonly string[] | undefined {
        return plan.steps.find((step) => step.title === EosPlan.REPLACE)?.send;
    }

    private static fold(config: string): string {
        const lines = config.replace(/\r/g, "").split("\n");
        const start = lines.indexOf(EosPlan.BANNER);
        const end = lines.indexOf(EosRender.BANNER_END, start);
        if (start === -1 || end === -1) return config;

        const text = JSON.stringify(lines.slice(start + 1, end).join("\n"));
        return [...lines.slice(0, start), `${EosPlan.BANNER} ${text}`, ...lines.slice(end + 1)].join("\n");
    }
}
