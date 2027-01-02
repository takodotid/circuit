import type { AnyDevice } from "../config/device";
import { writtenAt } from "../config/merge";
import { isPort, specOf, spell } from "../config/models";
import { Derive } from "../core/derive";
import type { Link } from "../model";

type LinkProblems = { findings: string[]; warnings: { device: string; message: string }[] };

export class Links {
    private static escape(text: string): string {
        return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }

    private static hasName(text: string | undefined, name: string): boolean {
        return new RegExp(`(^|\\s)${Links.escape(name)}($|[\\s,.;:)])`).test(text ?? "");
    }

    /** The port without a link that a description gives, such as `fw-01 port6`. */
    private static describedFarEnd(
        name: string,
        description: string | undefined,
        devices: Record<string, AnyDevice>
    ): { device: string; port: string } | undefined {
        const far = Object.values(devices).filter((device) => device.name !== name && Links.hasName(description, device.name));
        return far
            .flatMap((device) =>
                Object.entries(device.interfaces?.ethernet ?? {}).flatMap(([port, { link }]) => {
                    const names = [port, spell(device.platform, device.model, port)];
                    const given = !link && names.some((each) => Links.hasName(description, each));
                    return given ? [{ device: device.name, port }] : [];
                })
            )
            .at(0);
    }

    private static outsideProblems({ outside, device }: Link, at: string, devices: Record<string, AnyDevice>): string[] {
        if (typeof outside !== "string" || !outside.trim())
            return [`${at}: the name must not be empty. Write the name of the equipment, such as "Example ISP".`];
        if (device !== undefined)
            return [`${at}: the link also has a device. If the far end is a device of the project, remove this field.`];
        if (devices[outside])
            return [
                `${at}: ${outside} is a device of the network. Write link: { device: ${JSON.stringify(outside)}, port } with its port.`,
            ];
        return [];
    }

    static check(name: string, device: AnyDevice, devices: Record<string, AnyDevice>): LinkProblems {
        const findings: string[] = [];
        const warnings: LinkProblems["warnings"] = [];
        for (const [port, settings] of Object.entries(device.interfaces?.ethernet ?? {})) {
            const at = `${writtenAt(device.interfaces?.ethernet, port, ["ethernet", port])}${name}: interfaces.ethernet.${port}`;
            if (specOf(device.platform, device.model) && !isPort(device.platform, device.model, port))
                findings.push(`${at}: ${device.model} has no port ${port}.`);
            if (!settings.link) {
                const far = Links.describedFarEnd(name, settings.description, devices);
                if (far)
                    warnings.push({
                        device: name,
                        message: `${at}.description is ${JSON.stringify(settings.description)}, but the port has no link. Write link: { device: ${JSON.stringify(far.device)}, port: ${JSON.stringify(far.port)} } there, and a link to ${name} ${port} at the far end.`,
                    });
                continue;
            }
            const link = Derive.cable(settings);
            if (!link) {
                findings.push(...Links.outsideProblems(settings.link, `${at}.link.outside`, devices));
                continue;
            }
            const far = devices[link.device]?.interfaces?.ethernet?.[link.port];
            if (!devices[link.device]) findings.push(`${at}.link: the network has no device ${link.device}.`);
            else if (!far) findings.push(`${at}.link: ${link.device} has no port ${link.port}.`);
            else if (far.link?.device !== name || far.link.port !== port)
                findings.push(
                    `${at}.link: ${link.device} ${link.port} has no link to ${name} ${port}. Write a link there, or correct this link.`
                );
            else if (far.link.through !== link.through)
                findings.push(`${at}.link: the two ends have different values of through. Write the same value at the two ends.`);
            else {
                const farPort = spell(devices[link.device]!.platform, devices[link.device]!.model, link.port);
                if (!Links.hasName(settings.description, link.device) || !Links.hasName(settings.description, farPort))
                    warnings.push({
                        device: name,
                        message: `${at}.description ${settings.description === undefined ? "is not set" : `is ${JSON.stringify(settings.description)}`}. Write the far end in it: ${link.device} ${farPort}.`,
                    });
            }
        }
        return { findings, warnings };
    }
}
