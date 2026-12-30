import { Address } from "../../core/address";
import { Derive } from "../../core/derive";
import type { AclRule, Device, Dscp, Family, MarkingRule, Prefix } from "../../model";
import type { Group } from "../line-diff";
import { VrpAcls } from "./acls";
import { VrpQos } from "./qos";

type FamilyRule = { number: number; rule: MarkingRule; matches: string[] };

export class VrpMarking {
    private static readonly STEP = 5;

    private static readonly FAMILIES = ["ipv4", "ipv6"] as const;

    private static readonly IF_MATCH: Record<Family, { acl: string; dscp: string }> = {
        ipv4: { acl: "if-match acl", dscp: "if-match dscp" },
        ipv6: { acl: "if-match ipv6 acl", dscp: "if-match ipv6 dscp" },
    };

    private static readonly PRINTED_BY_NAME: readonly Dscp[] = [
        ...(["cs1", "cs2", "cs3", "cs4", "cs5", "cs6", "cs7", "ef"] as const),
        ...(["af11", "af12", "af13", "af21", "af22", "af23", "af31", "af32", "af33", "af41", "af42", "af43"] as const),
    ];

    private static readonly CLASSIFIER = /^traffic classifier (\S+) type and$/;

    private static readonly APPLIED = /^traffic-policy \S+ global inbound$/;

    static lines(device: Device): string[] {
        const rules = device.qos?.marking ?? [];
        if (!rules.length) return [];

        const lines: string[] = [];
        const byFamily = VrpMarking.FAMILIES.map((family) => ({ family, rules: VrpMarking.rulesOf(device, family) }));

        for (const { family, rules: own } of byFamily) {
            for (const { number, rule, matches } of own) {
                lines.push(VrpAcls.header(VrpMarking.name(number), family));
                matches.forEach((match, at) => {
                    const id = (at + 1) * VrpMarking.STEP;
                    lines.push(` rule ${id} permit ${match}`, ...(rule.description ? [` rule ${id} description ${rule.description}`] : []));
                });
                lines.push("#");
            }
        }

        for (const { family, rules: own } of byFamily) {
            for (const { number, rule } of own) {
                const { acl, dscp } = VrpMarking.IF_MATCH[family];
                const arrives = rule.if?.dscp;
                lines.push(
                    `traffic classifier ${VrpMarking.classifier(number, family)} type and`,
                    ` ${acl} ${VrpMarking.name(number)}`,
                    ...(typeof arrives === "string" ? [` ${dscp} ${VrpMarking.spell(arrives)}`] : []),
                    "#"
                );
            }
        }

        const behaviors = new Map<string, string[]>();
        for (const [index, rule] of rules.entries()) {
            const queue = VrpQos.markedClass(device, rule);
            const name = VrpMarking.behavior(rule, index + 1);
            if (!name || behaviors.has(name)) continue;
            behaviors.set(name, [
                ...(rule.then.dscp ? [` remark dscp ${VrpMarking.spell(rule.then.dscp)}`] : []),
                ...(queue ? [` remark local-precedence ${queue}`] : []),
            ]);
        }
        for (const [name, body] of behaviors) lines.push(`traffic behavior ${name}`, ...body, "#");

        const applied: string[] = [];
        for (const { family, rules: own } of byFamily) {
            const bound = own.filter(({ rule, number }) => VrpMarking.behavior(rule, number));
            if (!bound.length) continue;

            lines.push(`traffic policy ${VrpMarking.policy(family)}`);
            bound.forEach(({ number, rule }, at) =>
                lines.push(
                    ` classifier ${VrpMarking.classifier(number, family)} behavior ${VrpMarking.behavior(rule, number)} precedence ${(at + 1) * VrpMarking.STEP}`
                )
            );
            lines.push("#");
            applied.push(`traffic-policy ${VrpMarking.policy(family)} global inbound`);
        }

        return applied.length ? [...lines, ...applied, "#"] : lines;
    }

    static unsupported(device: Device): string[] {
        const found: string[] = [];

        (device.qos?.marking ?? []).forEach((rule, index) => {
            const where = `qos.marking[${index}]`;
            if (rule.then.pcp !== undefined)
                found.push(
                    `${where}.then.pcp: The switch sets the 802.1p priority only of the packets that it switches, and not of those that it routes. Remove pcp.`
                );
            for (const key of ["in_interface", "out_interface"] as const)
                if (rule.if?.[key] !== undefined)
                    found.push(`${where}.if.${key}: Circuit cannot do this on VRP at this time. Remove ${key}.`);
            for (const way of ["src", "dst"] as const)
                if (rule.if?.[way] !== undefined && rule.if[`${way}_address_set`] !== undefined)
                    found.push(
                        `${where}.if.${way} with ${way}_address_set: Circuit cannot do this on VRP at this time. Remove one of the two.`
                    );

            const protocol = rule.if?.protocol;
            const ported = rule.if?.src_port !== undefined || rule.if?.dst_port !== undefined;
            if (ported && protocol && protocol !== "tcp" && protocol !== "udp")
                found.push(
                    `${where}.if, ports with protocol ${protocol}: Only TCP and UDP have ports. Remove the ports, or write tcp or udp.`
                );
        });

        return found;
    }

    static experimental(device: Device): string[] {
        return device.qos?.marking?.length ? ["qos.marking"] : [];
    }

    static undo(line: string): string | undefined {
        const classifier = VrpMarking.CLASSIFIER.exec(line);
        return classifier ? `undo traffic classifier ${classifier[1]}` : undefined;
    }

    static head(line: string): string | undefined {
        return /^(classifier \S+ behavior|traffic (behavior|policy)) /.test(line) ? line : undefined;
    }

    static order(groups: Group[]): void {
        const top = groups.find((group) => group.path.length === 0);
        if (!top) return;

        const applied = top.remove.filter((line) => VrpMarking.APPLIED.test(line));
        top.remove = [...applied, ...top.remove.filter((line) => !applied.includes(line))];
    }

    private static rulesOf(device: Device, family: Family): FamilyRule[] {
        return (device.qos?.marking ?? []).flatMap((rule, index) => {
            const matches = [...new Set(VrpAcls.matchesOf(VrpMarking.aclRule(device, rule), family))];
            return matches.length ? [{ number: index + 1, rule, matches }] : [];
        });
    }

    private static aclRule(device: Device, rule: MarkingRule): AclRule {
        const match = rule.if ?? {};
        const set = (name: string) =>
            Derive.addressSet(device, name).map((entry) =>
                entry.includes("/") ? (entry as Prefix) : (`${entry}/${Address.bits(Address.family(entry))}` as Prefix)
            );
        const src = match.src_address_set ? set(match.src_address_set) : match.src;
        const dst = match.dst_address_set ? set(match.dst_address_set) : match.dst;
        const { family, protocol, src_port: srcPort, dst_port: dstPort } = match;
        return { if: { family, protocol, src, dst, src_port: srcPort, dst_port: dstPort }, then: "accept" };
    }

    private static spell(dscp: Dscp): string {
        if (dscp === "cs0") return "default";
        return VrpMarking.PRINTED_BY_NAME.includes(dscp) ? dscp : `${Derive.DSCP[dscp]}`;
    }

    private static name(number: number): string {
        return `circuit-marking-${number}`;
    }

    private static classifier(number: number, family: Family): string {
        return `${VrpMarking.name(number)}-${family}`;
    }

    private static behavior(rule: MarkingRule, number: number): string | undefined {
        if (rule.then.class !== undefined) return VrpMarking.name(number);
        return rule.then.dscp ? `circuit-dscp-${rule.then.dscp}` : undefined;
    }

    private static policy(family: Family): string {
        return `circuit-marking-${family}`;
    }
}
