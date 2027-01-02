import type { Device, Finding } from "../model";
import { Platforms } from "../platforms";
import { CrossChecks } from "./cross";
import { BuiltInChecks } from "./built-in";
import type { NetworkChecks } from "./built-in";
import { DeviceChecks } from "./device";

export type { NetworkChecks } from "./built-in";

/** `"show"` is for a tool that does not change a device. */
type Options = { experimental?: boolean | "show" };

export class Checks {
    private static untested(field: string, { experimental = false }: Options): Pick<Finding, "level" | "message"> {
        const problem = `${field} is not tested on a real device.`;
        if (!experimental) return { level: "error", message: `${problem} To send it, add --experimental.` };

        const how = experimental === "show" ? "" : " To send it, use circuit apply --experimental.";
        return { level: "warning", message: `${problem}${how} First, test it on a lab device.` };
    }

    static run(devices: readonly Device[], checks: NetworkChecks | undefined, options: Options = {}): Finding[] {
        const findings: Finding[] = [];

        for (const device of devices) {
            findings.push(...DeviceChecks.run(device));

            const adapter = Platforms.find(device.platform);
            if (!adapter) {
                findings.push({ level: "error", device: device.name, message: `Circuit has no adapter for platform ${device.platform}.` });
                continue;
            }

            for (const field of adapter.unsupported(device)) {
                findings.push({ level: "error", device: device.name, message: `${device.platform} cannot use ${field}` });
            }
            for (const field of adapter.experimental?.(device) ?? []) {
                findings.push({ device: device.name, ...Checks.untested(field, options) });
            }
            findings.push(...(adapter.checks?.(device) ?? []));
        }

        findings.push(...CrossChecks.run(devices));
        findings.push(...BuiltInChecks.run(devices, checks));

        return findings;
    }
}
