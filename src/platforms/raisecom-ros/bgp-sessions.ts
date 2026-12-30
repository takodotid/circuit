import { Address } from "../../core/address";
import type { Device } from "../../model";
import type { BgpSession, ReadSession } from "../platform";

type Row = { address: string; upDown: string; state: string };

export class RaisecomRosBgpSessions {
    static readonly COMMAND = "show ip bgp summary";

    private static readonly FIELDS_BEFORE_STATE = 8;

    static async read(device: Device, session: ReadSession): Promise<BgpSession[]> {
        const rows = RaisecomRosBgpSessions.rows(await session.run(RaisecomRosBgpSessions.COMMAND));

        return Object.entries(device.routing?.bgp?.neighbors ?? {}).flatMap(([name, neighbor]): BgpSession[] => {
            if (!neighbor) return [];

            const address = Address.canonical(neighbor.address);
            const found = rows.find((row) => Address.canonical(row.address) === address);
            if (!found) return [{ neighbor: name, remote: "-", established: false, prefixes: "-", uptime: "no session" }];

            const up = /^\d+$/.test(found.state);
            return [
                {
                    neighbor: name,
                    remote: found.address,
                    established: up,
                    prefixes: up ? found.state : "-",
                    uptime: up ? found.upDown : "-",
                    ...(up ? {} : { reason: found.state }),
                },
            ];
        });
    }

    static rows(answer: string): Row[] {
        const lines = answer.replace(/\r/g, "").split("\n");
        const header = lines.findIndex((line) => /^\s*Neighbor\s+V\s+AS\s+MsgRcvd/.test(line));
        if (header === -1) return [];

        return lines.slice(header + 1).flatMap((line): Row[] => {
            const words = line.trim().split(/\s+/);
            if (words.length <= RaisecomRosBgpSessions.FIELDS_BEFORE_STATE || !Address.isValid(words[0]!)) return [];

            const state = words.slice(RaisecomRosBgpSessions.FIELDS_BEFORE_STATE).join(" ");
            return [{ address: words[0]!, upDown: words[RaisecomRosBgpSessions.FIELDS_BEFORE_STATE - 1]!, state }];
        });
    }
}
