import { readFileSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import { join } from "node:path";
import { portsOf, spell } from "../config/models";
import type { ProjectModel } from "../config/models";
import { ProjectModelList } from "../core/project-model-list";
import { Platforms } from "../platforms";
import { Format } from "./format";
import { NetworkFile } from "./network-file";
import type { AddedModel } from "./network-file";
import { ProjectCommands } from "./project-commands";
import { Ui } from "./ui";

export class Learn {
    private static readonly PLATFORM = "routeros";
    private static readonly FIRST_USER = "admin";
    private static readonly FILE = "circuit.ts";
    private static readonly TITLE_CHARS = 16;

    static async run(address: string | undefined, flags: { user?: string; port: number }): Promise<void> {
        if (!Ui.interactive) Ui.fail("`circuit learn` shows prompts. Run it in a terminal.");
        if (address !== undefined && !isIP(address)) Ui.fail(`${address} is not an IP address. Write an address, such as 192.0.2.1.`);

        const root = ProjectCommands.findOrFail();
        const host =
            address ??
            (await Ui.text("Type the IP address of the device.", {
                check: (value) => (isIP(value.trim()) ? undefined : "Type an IP address, such as 192.0.2.1."),
            }));
        const user = flags.user ?? (await Ui.text("Type the user name.", { initial: Learn.FIRST_USER }));
        const password = await Ui.secret(`Type the password of ${user}. Circuit does not save it.`, { empty: true });

        const adapter = Platforms.get(Learn.PLATFORM);
        const { os, model, spec } = await Ui.step(`Read the hardware of ${host}`, () =>
            adapter.learn!({ host: host.trim(), port: flags.port, user: user.trim(), password: () => password })
        );
        console.log(Ui.bold(`${os}, ${model}`));
        if (!spec) return Ui.done(`Circuit has this model. Write \`model: "${model}"\` in the file of the device.`);

        const added = { platform: Learn.PLATFORM, model, spec };
        Learn.show(added);
        await Learn.write(root, added);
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
