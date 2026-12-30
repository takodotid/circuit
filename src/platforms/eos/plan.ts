import { LineDiff } from "../line-diff";
import type { Dialect } from "../line-diff";
import type { ApplyOptions, Plan } from "../platform";
import { EosRender } from "./render";

/** What changes, shown line by line as a diff, and sent as the whole configuration: an apply replaces it in a session. */
export class EosPlan {
    /** The step that holds the configuration an apply sends. */
    private static readonly REPLACE = "the whole configuration, in a session from the factory default";

    /** Lines a switch prints from its factory default whatever the render holds, which an apply that starts from the factory default keeps. */
    private static readonly FACTORY = ["no aaa root", "spanning-tree mode mstp", "no ip routing"];

    /** The line a fold gives a banner. */
    private static readonly BANNER = "banner login";

    private static readonly DIALECT: Dialect = {
        // Every block is indented, so a line followed by deeper lines opens one.
        block: /$^/,
        indented: true,
        terminator: "!",
        // An SNMPv3 user's engine ID line is the switch's own, written when the first user is.
        ignore: (line) =>
            line.startsWith("!") || line === "end" || EosPlan.FACTORY.includes(line) || line.startsWith("snmp-server engineID local "),
        // Nothing is undone line by line: the session starts from the factory default.
        undo: (line) => `no ${line}`,
        leave: "exit",
        // A password prints as its hash with a salt of its own, an SNMP community in clear, and the other keys as ciphers or localized keys, which the read hides.
        canon: (line) =>
            line
                .replace(/ secret sha512 \S+$/, " secret sha512 <secret>")
                .replace(/^(enable password sha512) \S+$/, "$1 <secret>")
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

    /** Each VLAN ID of a list on its own, so two lists of the same VLANs compare as equal however each writes its runs. */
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
                    show: [`= ${config.length} lines, committed with a timer, confirmed after a fresh login, then written`],
                    send: config,
                },
            ],
            problems: [],
        };
    }

    /** The configuration a plan sends, or nothing when it sends nothing. */
    static configOf(plan: Plan): readonly string[] | undefined {
        return plan.steps.find((step) => step.title === EosPlan.REPLACE)?.send;
    }

    /** A banner's text on one line, so its lines compare as one setting and none is taken for a line at the top level. */
    private static fold(config: string): string {
        const lines = config.replace(/\r/g, "").split("\n");
        const start = lines.indexOf(EosPlan.BANNER);
        const end = lines.indexOf(EosRender.BANNER_END, start);
        if (start === -1 || end === -1) return config;

        const text = JSON.stringify(lines.slice(start + 1, end).join("\n"));
        return [...lines.slice(0, start), `${EosPlan.BANNER} ${text}`, ...lines.slice(end + 1)].join("\n");
    }
}
