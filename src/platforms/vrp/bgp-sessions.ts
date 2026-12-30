import { Address } from "../../core/address";
import type { Device } from "../../model";
import type { BgpSession, ReadSession } from "../platform";
import { VrpBgp } from "./bgp";

type Row = { address: string; upDown: string; state: string; received: string };

export class VrpBgpSessions {
    private static readonly ESTABLISHED = "Established";

    private static readonly FIELDS_PER_ROW = 9;

    static async read(device: Device, session: ReadSession): Promise<BgpSession[]> {
        const neighbors = Object.entries(device.routing?.bgp?.neighbors ?? {});
        const lists = new Map<string, Row[]>();

        const rows = async (command: string) => {
            if (!lists.has(command)) lists.set(command, VrpBgpSessions.rows(await session.run(command)));
            return lists.get(command)!;
        };

        const sessions: BgpSession[] = [];
        for (const [name, neighbor] of neighbors) {
            const vrf = VrpBgp.settingsOf(device, neighbor).vrf;
            const command = vrf
                ? `display bgp vpnv4 vpn-instance ${vrf} peer`
                : Address.family(neighbor.address) === "ipv6"
                  ? "display bgp ipv6 peer"
                  : "display bgp peer";
            const address = Address.canonical(neighbor.address);
            const found = (await rows(command)).find((row) => Address.canonical(row.address) === address);

            if (!found) {
                sessions.push({ neighbor: name, remote: "-", established: false, prefixes: "-", uptime: "no session" });
                continue;
            }

            const up = found.state === VrpBgpSessions.ESTABLISHED;
            sessions.push({
                neighbor: name,
                remote: found.address,
                established: up,
                prefixes: up ? found.received : "-",
                uptime: up ? found.upDown : "-",
                ...(up ? {} : { reason: found.state }),
            });
        }

        return sessions;
    }

    static rows(answer: string): Row[] {
        const lines = answer.replace(/\r/g, "").split("\n");
        const header = lines.findIndex((line) => /^\s*Peer\s+V\s+AS\s+MsgRcvd/.test(line));
        if (header === -1) return [];

        return lines.slice(header + 1).flatMap((line): Row[] => {
            const words = line.trim().split(/\s+/);
            if (words.length !== VrpBgpSessions.FIELDS_PER_ROW || !Address.isValid(words[0]!)) return [];

            const [address, , , , , , upDown, state, received] = words as [string, ...string[]];
            return [{ address, upDown: upDown!, state: state!, received: received! }];
        });
    }
}
