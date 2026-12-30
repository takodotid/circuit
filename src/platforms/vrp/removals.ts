import type { Group } from "../line-diff";
import type { Step } from "../platform";

type Kind = { title: string; matches: RegExp };

export class VrpRemovals {
    private static readonly AFTER_INTERFACES: readonly Kind[] = [
        { title: "LAGs no longer used", matches: /^interface Eth-Trunk\d+$/ },
        { title: "ACLs no longer used", matches: /^acl (number \d+|(ipv6 )?name \S+ advance)$/ },
        { title: "DHCPv6 pools no longer used", matches: /^dhcpv6 pool / },
        { title: "CAR profiles no longer used", matches: /^qos car (?!inbound )\S+ / },
    ];

    private static readonly AFTER_MPLS: readonly Kind[] = [{ title: "Loopbacks no longer used", matches: /^interface LoopBack\d+$/ }];

    static taken(top: Group | undefined, undo: (line: string) => string): { afterInterfaces: Step[]; afterMpls: Step[] } {
        const take = (kinds: readonly Kind[]): Step[] =>
            kinds.flatMap(({ title, matches }) => {
                const gone = top?.remove.filter((line) => matches.test(line)) ?? [];
                if (top) top.remove = top.remove.filter((line) => !matches.test(line));
                return gone.length ? [{ title, show: gone.map((line) => `- ${line}`), send: gone.map((line) => undo(line)) }] : [];
            });

        return { afterInterfaces: take(VrpRemovals.AFTER_INTERFACES), afterMpls: take(VrpRemovals.AFTER_MPLS) };
    }
}
