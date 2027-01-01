import type { AnyDevice } from "circuit";

const STEP = 10;
const LONGEST = { ip: 32, ipv6: 128 };

const familyOf = (prefix: string) => (prefix.includes(":") ? "ipv6" : "ip");

export function policies({ routing }: AnyDevice): string[] {
    const prefixes = (set: string): readonly string[] => {
        const found = routing?.prefix_sets?.[set];
        return found && "prefixes" in found ? Object.values(found.prefixes) : [];
    };

    const lists = Object.keys(routing?.prefix_sets ?? {}).flatMap((set) =>
        prefixes(set).map((prefix, i) => {
            const family = familyOf(prefix);
            return `${family} prefix-list ${set} seq ${(i + 1) * STEP} permit ${prefix} le ${LONGEST[family]}`;
        })
    );

    const maps = Object.entries(routing?.policies ?? {}).flatMap(([policy, rules]) =>
        (rules ?? []).flatMap((rule, i) => {
            const set = "if" in rule ? rule.if?.prefix_set : undefined;
            const action = "then" in rule && rule.then === "accept" ? "permit" : "deny";
            return [
                `route-map ${policy} ${action} ${(i + 1) * STEP}`,
                ...(set ? [` match ${familyOf(prefixes(set)[0] ?? "")} address prefix-list ${set}`] : []),
                "exit",
            ];
        })
    );

    return [...lists, ...maps];
}
