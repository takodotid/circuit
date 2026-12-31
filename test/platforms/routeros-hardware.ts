import { RouterOsLearn } from "../../src/platforms/routeros/learn";

const HALF_AND_FULL = (speeds: readonly string[]) => speeds.flatMap((speed) => [`${speed}-baseT-half`, `${speed}-baseT-full`]).join(";");

export const GIGABIT = HALF_AND_FULL(["10M", "100M", "1G"]);

/** The answers of a router to the commands of `circuit learn`, in the format of a CCR2216 with 7.24.8. */
export class RouterOsHardware {
    static answers(model: string, ports: Readonly<Record<string, string>>, changes: Readonly<Record<string, string>> = {}) {
        return {
            [RouterOsLearn.RESOURCE]: [
                "uptime: 2w2d6h26m46s",
                "                  version: 7.24.8 (long-term) ",
                "        architecture-name: arm64              ",
                `               board-name: ${model}`,
                "                 platform: MikroTik",
            ].join("\n"),
            [RouterOsLearn.BOARD]: `routerboard: yes                \n             model: ${model}\n  upgrade-firmware: 7.24.8`,
            [RouterOsLearn.PORTS]: Object.entries(ports)
                .map(([name, supported]) => `${name}|${supported}`)
                .join("\n"),
            [RouterOsLearn.SWITCHES]: '0  name="switch1" type=Marvell-98DX3255 mirror-target=none l3-hw-offloading=no',
            [RouterOsLearn.SERIAL_PORTS]:
                "Columns: NAME, CHANNELS, USED-BY, BAUD-RATE\n#  NAME     CHANNELS  USED-BY             BAUD-RATE\n0  serial0         1  Serial Console(#0)     115200",
            ...changes,
        };
    }

    static numbered(prefix: string, count: number, supported: string, first = 1): Record<string, string> {
        return Object.fromEntries(Array.from({ length: count }, (_, index) => [`${prefix}${first + index}`, supported]));
    }

    static ccr2116(): Record<string, string> {
        return {
            ...RouterOsHardware.numbered("ether", 13, GIGABIT),
            ...RouterOsHardware.numbered("sfp-sfpplus", 4, `${GIGABIT};1G-baseX;10G-baseSR-LR;10G-baseCR`),
        };
    }
}
