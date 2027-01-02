import type { Port } from "../../config/interfaces";
import { Catalog } from "../../core/catalog";
import { Derive } from "../../core/derive";
import type { Device } from "../../model";

type Fec = NonNullable<Port<string, string, string, string>["fec"]>;

export class RouterOsFec {
    private static readonly MODES: Record<Fec, { name: string; speeds: readonly string[] }> = {
        rs: { name: "fec91", speeds: ["25g", "50g", "100g"] },
        base_r: { name: "fec74", speeds: ["25g", "40g", "50g"] },
        off: { name: "off", speeds: ["25g", "40g", "50g", "100g"] },
    };

    static mode(fec: Fec | undefined): string | undefined {
        return fec && RouterOsFec.MODES[fec].name;
    }

    static unsupported(device: Device): string[] {
        return Derive.ports(device).flatMap(([name, { fec, speed }]) =>
            !fec || RouterOsFec.MODES[fec].speeds.includes(speed ?? Catalog.highestSpeed(device, name) ?? "")
                ? []
                : [
                      `interfaces.ethernet.${name}.fec ${fec}: RouterOS does not have this mode at the speed of the port. It has rs at 25g, 50g, and 100g, and base_r at 25g, 40g, and 50g. Write a mode that the speed has.`,
                  ]
        );
    }
}
