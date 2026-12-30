import { Derive } from "../core/derive";
import type { Device, Isis, IsisAuthentication } from "../model";
import { PrefixPolicyChecks } from "./prefix-policy";

type Report = (message: string) => void;

export class IsisChecks {
    private static readonly NET = /^[0-9a-f]{2}(\.[0-9a-f]{4}){3,9}\.00$/i;
    private static readonly MAX_METRIC = 16_777_214;
    private static readonly MAX_KEY_ID = 65_535;
    private static readonly LEVELS: Record<Isis["level_capability"], readonly string[]> = {
        "level-1": ["1"],
        "level-2": ["2"],
        "level-1-2": ["1", "2"],
    };
    private static readonly LEAK = {
        match: "a leak selects level 2 routes only by their prefix",
        set: "a leak does not change a route",
    };

    static check(device: Device, report: Report): void {
        const isis = device.routing?.isis;
        if (!isis) return;

        if (!IsisChecks.NET.test(isis.net))
            report(
                `routing.isis.net is '${isis.net}', which is not a NET. Write the area, the system ID (three groups of four hex digits), and 00, such as 49.0001.0102.5500.1001.00.`
            );

        if (!isis.address_families.length) report("routing.isis.address_families is empty. Write one or more of ipv4 and ipv6.");
        if (isis.multi_topology && !isis.address_families.includes("ipv6"))
            report(
                "routing.isis.multi_topology is on, but IS-IS does not route IPv6. Add ipv6 to address_families, or remove multi_topology."
            );

        const leak = isis.level2_to_level1;
        if (leak && isis.level_capability !== "level-1-2")
            report(
                `routing.isis.level2_to_level1: level_capability is ${isis.level_capability}, but only a router on the two levels can leak level 2 routes into level 1. Remove it, or write level_capability: "level-1-2".`
            );
        if (leak)
            PrefixPolicyChecks.check(
                device,
                `routing.isis.level2_to_level1.import_policy ${leak.import_policy}`,
                leak.import_policy,
                IsisChecks.LEAK,
                report
            );

        IsisChecks.keyId("routing.isis.authentication", isis.authentication, report);
        for (const [level, settings] of Object.entries(isis.levels ?? {})) {
            const at = `routing.isis.levels.${level}`;
            IsisChecks.keyId(`${at}.authentication`, settings?.authentication, report);
            if (!IsisChecks.LEVELS[isis.level_capability].includes(level))
                report(`${at}: level_capability is ${isis.level_capability}, thus the device does not run level ${level}. Remove it.`);
            if (settings?.authentication && isis.authentication)
                report(`${at}.authentication is set, but routing.isis.authentication signs all levels. Remove one of them.`);
        }

        for (const [name, settings] of Object.entries(isis.interfaces)) {
            const at = `routing.isis.interfaces.${name}`;
            const metric = settings?.metric;
            if (metric !== undefined && !(Number.isInteger(metric) && metric >= 1 && metric <= IsisChecks.MAX_METRIC))
                report(`${at}.metric ${metric} is not an integer from 1 to ${IsisChecks.MAX_METRIC}.`);

            const vrf = Derive.settings(device, name)?.vrf;
            if (vrf)
                report(
                    `${at}: ${name} is in VRF ${vrf}, but IS-IS runs in the main routing table. Remove the interface from routing.isis.interfaces.`
                );
        }
    }

    private static keyId(at: string, authentication: IsisAuthentication | undefined, report: Report): void {
        const id = authentication?.key_id;
        if (id !== undefined && !(Number.isInteger(id) && id >= 0 && id <= IsisChecks.MAX_KEY_ID))
            report(`${at}.key_id ${id} is not an integer from 0 to ${IsisChecks.MAX_KEY_ID}.`);
    }
}
