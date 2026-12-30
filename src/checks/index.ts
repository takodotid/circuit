import type { Device, Finding } from "../model";
import { Platforms } from "../platforms";
import { CrossChecks } from "./cross";
import { BuiltInChecks } from "./built-in";
import type { NetworkChecks } from "./built-in";
import { DeviceChecks } from "./device";

export type { NetworkChecks } from "./built-in";

export class Checks {
    static run(devices: readonly Device[], checks: NetworkChecks | undefined, options: { experimental?: boolean } = {}): Finding[] {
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
                findings.push(
                    options.experimental
                        ? {
                              level: "warning",
                              device: device.name,
                              message: `${field} is not tested on a real device. To send it, use circuit apply --experimental. First, test it on a lab device.`,
                          }
                        : {
                              level: "error",
                              device: device.name,
                              message: `${field} is not tested on a real device. To send it, add --experimental.`,
                          }
                );
            }
            findings.push(...(adapter.checks?.(device) ?? []));
        }

        findings.push(...CrossChecks.run(devices));
        findings.push(...BuiltInChecks.run(devices, checks));

        return findings;
    }
}
