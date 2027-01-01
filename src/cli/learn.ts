import { readFileSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import { join } from "node:path";
import { MODELS, portsOf, spell } from "../config/models";
import type { ProjectModel } from "../config/models";
import { ProjectModelList } from "../core/project-model-list";
import type { Console } from "../model";
import { DeviceHardware } from "../platforms/device-hardware";
import { SerialConsole } from "../transport/console";
import { Format } from "./format";
import { NetworkFile } from "./network-file";
import type { AddedModel } from "./network-file";
import { ProjectCommands } from "./project-commands";
import { Ui } from "./ui";

type LearnFlags = { user?: string; port: number; console?: string; baud?: number };

type Target = { name: string; way: { host: string; port: number } | { console: Console } };

export class Learn {
    private static readonly FIRST_USER = "admin";
    private static readonly FILE = "circuit.ts";
    private static readonly ROUTEROS = "routeros";
    private static readonly TITLE_CHARS = 16;
    static readonly BAUD = 115_200;
    private static readonly SSH = "ssh";
    private static readonly OTHER_PORT = "other";

    static async run(address: string | undefined, flags: LearnFlags): Promise<void> {
        if (!Ui.interactive) Ui.fail("`circuit learn` shows prompts. Run it in a terminal.");
        if (address !== undefined && !isIP(address)) Ui.fail(`${address} is not an IP address. Write an address, such as 192.0.2.1.`);

        if (address !== undefined && (flags.console ?? flags.baud) !== undefined)
            Ui.fail("An IP address is for SSH. Remove the address, or remove `--console` and `--baud`.");

        const root = ProjectCommands.findOrFail();
        const { name, way } = await Learn.target(address, flags);
        const user = flags.user ?? (await Ui.text("Type the user name.", { initial: Learn.FIRST_USER }));
        const password = await Ui.secret(`Type the password of ${user}. Circuit does not save it.`, { empty: true });

        const { platform, os, model, spec, unsupported } = await Ui.step(`Read the hardware of ${name}`, () =>
            DeviceHardware.read({ ...way, user: user.trim(), password })
        ).catch((error: unknown) => {
            if (!("console" in way)) throw error;
            return Ui.fail(`${name}: ${SerialConsole.explain(error, way.console.port)}`);
        });
        console.log(Ui.bold(`${os}, ${model}`));
        if (unsupported) Ui.fail(`${name}: ${unsupported}`);
        if (!spec || Object.hasOwn((MODELS as Record<string, object>)[platform]!, model))
            return Ui.done(
                `Circuit has this model. Write \`platform: "${platform}"\` and \`model: "${model}"\` in the file of the device.`
            );

        const added = { platform, model, spec };
        Learn.show(added);
        await Learn.write(root, added);
    }

    private static async target(address: string | undefined, flags: LearnFlags): Promise<Target> {
        const way = flags.console ?? (address === undefined ? await Learn.selectWay() : Learn.SSH);
        if (way === Learn.SSH) {
            const host = address ?? (await Learn.askAddress());
            return { name: host, way: { host, port: flags.port } };
        }

        const port = way === Learn.OTHER_PORT ? await Learn.askPort() : way;
        const baud = flags.baud ?? Learn.BAUD;
        return { name: `${port}, ${baud} baud`, way: { console: { port, baud } } };
    }

    private static selectWay(): Promise<string> {
        return Ui.select("Select the connection to the device.", [
            { value: Learn.SSH, label: "SSH", hint: "the device has an IP address" },
            ...SerialConsole.usbPorts().map((port) => ({ value: port, label: port, hint: "a console cable" })),
            { value: Learn.OTHER_PORT, label: "A different console port" },
        ]);
    }

    private static async askAddress(): Promise<string> {
        const address = await Ui.text("Type the IP address of the device.", {
            check: (value) => (isIP(value.trim()) ? undefined : "Type an IP address, such as 192.0.2.1."),
        });
        return address.trim();
    }

    private static async askPort(): Promise<string> {
        const example = process.platform === "win32" ? "COM3" : "/dev/ttyUSB0";
        const port = await Ui.text("Type the console port of this computer.", {
            placeholder: example,
            check: (value) => (SerialConsole.portProblem(value.trim()) ? `Type a console port, such as ${example}.` : undefined),
        });
        return port.trim();
    }

    private static show({ platform, model, spec }: AddedModel): void {
        ProjectModelList.clear();
        const problems = ProjectModelList.add({ [platform]: { [model]: spec } });
        if (problems.length) Ui.fail(problems.join("\n"));

        const line = (title: string, text: string) => console.log(`  ${title.padEnd(Learn.TITLE_CHARS)}${text}`);
        line(
            "ports",
            Object.keys(spec.ports)
                .map((kind) => Learn.ports(platform, model, spec, kind))
                .join(", ")
        );
        if (platform !== Learn.ROUTEROS) return;
        line("switch chip", spec.switch_chip ?? "none");
        line("serial console", spec.serial_console === false ? "no" : "yes");
    }

    private static ports(platform: string, model: string, spec: ProjectModel, kind: string): string {
        const names = portsOf(platform, model)
            .filter((port) => port.startsWith(`${kind}-`))
            .map((port) => spell(platform, model, port));
        const range = names.length > 1 ? `${names[0]} to ${names.at(-1)}` : names[0];
        return `${kind}: ${spec.ports[kind]} (${range})`;
    }

    private static async write(root: string, added: AddedModel): Promise<void> {
        const path = join(root, Learn.FILE);
        const text = readFileSync(path, "utf8");
        const file = NetworkFile.read(text);

        const network =
            file.networks.length > 1
                ? await Ui.select(
                      "Select the network of the device.",
                      file.networks.map((name) => ({ value: name, label: name }))
                  )
                : file.networks[0];
        if (network !== undefined && file.has(network, added))
            Ui.fail(`${Learn.FILE} has the model ${added.model} in models.${added.platform}. To learn it again, first remove it there.`);

        const changed = network === undefined ? undefined : file.with(network, added);
        if (changed === undefined) {
            Ui.note(NetworkFile.source(added), `Circuit cannot change models in ${Learn.FILE}. Add this text to circuit():`);
            return;
        }

        if (!(await Ui.confirm(`Add this model to ${Learn.FILE}?`, true))) return Ui.outro("Circuit made no changes.");

        writeFileSync(path, await Learn.formatted(root, text, changed));
        Ui.done(`Circuit added the model to ${Learn.FILE}. Write \`model: "${added.model}"\` in the file of the device.`);
    }

    /** A file with a different format keeps it, thus the change contains only the model. */
    private static async formatted(root: string, before: string, changed: string): Promise<string> {
        const style = Format.style(root);
        return (await Format.text(before, Learn.FILE, style)) === before ? Format.text(changed, Learn.FILE, style) : changed;
    }
}
