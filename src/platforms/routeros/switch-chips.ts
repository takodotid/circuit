import { Catalog } from "../../core/catalog";
import { Derive } from "../../core/derive";
import type { Device } from "../../model";

type ChipFunction = "routing" | "rules" | "storm_control";

/** The functions of the switch chips in MikroTik devices, from the MikroTik manual. */
export class RouterOsSwitchChips {
    private static readonly PRESTERA = [
        "98DX224S",
        "98DX226S",
        "98DX2528",
        "98DX3236",
        "98DX3255",
        "98DX3257",
        "98DX4310",
        "98DX7335",
        "98DX8208",
        "98DX8212",
        "98DX8216",
        "98DX8332",
        "98DX8525",
        "98CX8410",
    ];

    private static readonly WITH_RULES = ["88E6393X"];

    private static readonly WITH_UNTESTED_RULES = ["QCA8337", "Atheros8327", "Atheros8316", "QCA8386"];

    private static readonly WITHOUT_RULES = [
        "88E6191X",
        "88E6190",
        "MT7621",
        "MT7531",
        "RTL8367",
        "EN7523",
        "Atheros8227",
        "Atheros7240",
        "ICPlus175D",
        "IPQ-PPE",
    ];

    private static readonly FUNCTIONS: Readonly<Record<string, readonly ChipFunction[]>> = {
        ...Object.fromEntries(RouterOsSwitchChips.PRESTERA.map((chip) => [chip, ["routing", "rules", "storm_control"] as const])),
        ...Object.fromEntries(
            [...RouterOsSwitchChips.WITH_RULES, ...RouterOsSwitchChips.WITH_UNTESTED_RULES].map((chip) => [chip, ["rules"] as const])
        ),
        ...Object.fromEntries(RouterOsSwitchChips.WITHOUT_RULES.map((chip) => [chip, []])),
    };

    private static readonly EFFECTS: Readonly<Record<ChipFunction, string>> = {
        routing: "route in hardware",
        rules: "filter with switch rules",
        storm_control: "limit storms",
    };

    /** RouterOS shows a chip with its vendor, such as `Marvell-98DX3255` and `Atheros-8327`. */
    static named(type: string): string {
        const plain = (text: string) => text.replaceAll("-", "").toLowerCase();
        const known = Object.keys(RouterOsSwitchChips.FUNCTIONS).find((chip) => plain(type).endsWith(plain(chip)));

        return known ?? type.replace(/^[A-Za-z]+-/, "");
    }

    static unsupported(device: Device): string[] {
        const { model } = device;
        const chip = Catalog.switchChip(device.platform, model);
        const has = chip === undefined ? [] : RouterOsSwitchChips.FUNCTIONS[chip];
        if (!has) return [];

        const cause = (need: ChipFunction) =>
            chip === undefined
                ? `The ${model} has no switch chip, thus it cannot ${RouterOsSwitchChips.EFFECTS[need]}`
                : `The switch chip of the ${model}, ${chip}, cannot ${RouterOsSwitchChips.EFFECTS[need]}`;

        return RouterOsSwitchChips.uses(device)
            .filter(({ need }) => !has.includes(need))
            .map(({ where, need }) => `${where}: ${cause(need)}. Remove ${where.split(".").at(-1)}.`);
    }

    static experimental(device: Device): string[] {
        const chip = Catalog.switchChip(device.platform, device.model);
        if (chip === undefined) return [];

        const uses = RouterOsSwitchChips.uses(device);
        if (!RouterOsSwitchChips.FUNCTIONS[chip])
            return uses.map(({ where }) => `${where} on the switch chip ${chip}, which Circuit does not know`);
        if (!RouterOsSwitchChips.WITH_UNTESTED_RULES.includes(chip)) return [];
        return uses.filter(({ need }) => need === "rules").map(({ where }) => `${where} on the switch chip ${chip}`);
    }

    private static uses(device: Device): { where: string; need: ChipFunction }[] {
        const ports = Derive.ports(device).flatMap(([port, settings]) => [
            ...(settings.ingress_acl ? [{ where: `interfaces.ethernet.${port}.ingress_acl`, need: "rules" as const }] : []),
            ...(settings.ethertypes ? [{ where: `interfaces.ethernet.${port}.ethertypes`, need: "rules" as const }] : []),
            ...(settings.storm_control ? [{ where: `interfaces.ethernet.${port}.storm_control`, need: "storm_control" as const }] : []),
        ]);

        return [...(device.system?.hardware_offload ? [{ where: "system.hardware_offload", need: "routing" as const }] : []), ...ports];
    }
}
