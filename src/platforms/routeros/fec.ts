// Forward error correction (FEC) on a port: RouterOS's `fec-mode`.

import type { Port } from "../../config/interfaces";
import { Derive } from "../../core/derive";
import type { Device } from "../../model";

type Fec = NonNullable<Port<string, string, string, string>["fec"]>;

export class RouterOsFec {
    /** RouterOS's name for each FEC mode, and the speeds that have it (MikroTik's manual, `fec-mode`). */
    private static readonly MODES: Record<Fec, { name: string; speeds: readonly string[] }> = {
        rs: { name: "fec91", speeds: ["25g", "50g", "100g"] },
        base_r: { name: "fec74", speeds: ["25g", "40g", "50g"] },
        off: { name: "off", speeds: ["25g", "40g", "50g", "100g"] },
    };

    static mode(fec: Fec | undefined): string | undefined {
        return fec && RouterOsFec.MODES[fec].name;
    }

    /** A FEC mode that the port doesn't have at its fixed speed, or at its cage's. */
    static unsupported(device: Device): string[] {
        return Derive.ports(device).flatMap(([name, { fec, speed }]) =>
            !fec || RouterOsFec.MODES[fec].speeds.includes(speed ?? name.split("-")[0]!)
                ? []
                : [
                      `interfaces.ethernet.${name}.fec ${fec}, which RouterOS doesn't have at the port's speed: it has rs at 25g, 50g, and 100g, and base_r at 25g, 40g, and 50g`,
                  ]
        );
    }
}
