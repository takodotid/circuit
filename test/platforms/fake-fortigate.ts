import { FortiOsNode, FortiOsTree } from "../../src/platforms/fortios/tree";

type Level = { name: string; block: FortiOsNode; undo?: () => void };

/** A FortiGate that holds its config, and uses each line of a change immediately. */
export class FakeFortiGate {
    private static readonly VERSION = "Version: FortiGate-3700D v6.2.2,build1010,191008 (GA)\r\n";
    private static readonly REFUSED = "Command fail. Return code -61\r\n";

    readonly running: FortiOsNode;
    private readonly levels: Level[] = [];
    private vdom = "";

    constructor(
        config: string,
        private readonly rejects: (line: string, times: number) => boolean
    ) {
        this.running = FortiOsTree.parse(config);
    }

    private readonly seen = new Map<string, number>();

    prompt(): string {
        const name = this.levels.at(-1)?.name;
        return name ? `fw-01 (${name}) # ` : "fw-01 # ";
    }

    run(line: string): string {
        const [verb = ""] = line.split(" ", 1);
        const rest = line.slice(verb.length + 1);
        const times = (this.seen.get(line) ?? 0) + 1;
        this.seen.set(line, times);

        if (this.rejects(line, times)) return FakeFortiGate.REFUSED;
        if (line === "get system status")
            return `${FakeFortiGate.VERSION}Virtual domain configuration: ${this.multi() ? "multiple" : "disable"}\r\n`;
        if (line === "diagnose sys vd list") return "name=root/root index=0\r\nname=mgmt/mgmt index=1\r\n";
        if (line === "execute cfg save") return "config saved.\r\n";
        if (line === "execute cfg reload") return "no config to be reloaded.\r\n";
        if (verb === "show") return this.show(rest.replace("full-configuration ", ""));

        return this.change(verb, rest);
    }

    private multi(): boolean {
        return this.running.blocks.get("system global")?.settings.get("vdom-mode") === "multi-vdom";
    }

    private keyOf(section: string): string {
        return this.vdom && this.vdom !== "root" ? `@${this.vdom} ${section}` : section;
    }

    private show(section: string): string {
        const block = this.running.blocks.get(this.keyOf(section));
        return [`config ${section}`, ...(block ? FortiOsTree.lines(block, "    ") : []), "end", ""].join("\r\n");
    }

    private change(verb: string, rest: string): string {
        const level = this.levels.at(-1);

        if (verb === "config" && ["global", "vdom"].includes(rest)) {
            this.levels.push({ name: rest, block: new FortiOsNode() });
        } else if (verb === "config") {
            const inside = level && !["global", "vdom"].includes(level.name) && level.name !== this.vdom;
            this.levels.push({
                name: rest.split(" ").at(-1)!,
                block: inside ? level.block.block(rest) : this.running.block(this.keyOf(rest)),
            });
        } else if (verb === "edit" && level?.name === "vdom") {
            this.vdom = rest;
            this.levels.push({ name: rest, block: new FortiOsNode() });
        } else if (verb === "edit" && level) {
            this.edit(level.block, rest);
        } else if (verb === "set" && level) {
            const [key = ""] = rest.split(" ", 1);
            level.block.settings.set(key, rest.slice(key.length + 1));
        } else if (verb === "unset") {
            level?.block.settings.delete(rest);
        } else if (verb === "delete") {
            level?.block.entries.delete(FortiOsTree.bare(rest));
        } else if (verb === "abort") {
            if (!level?.undo) return "Unknown action 0\r\n";
            level.undo();
            this.levels.splice(-2);
        } else if (verb === "next" || verb === "end") {
            const closed = this.levels.pop();
            if (verb === "end" && closed?.undo) this.levels.pop();
            if (!this.levels.length || this.levels.at(-1)!.name === "vdom") this.vdom = "";
        }

        return "";
    }

    private edit(table: FortiOsNode, id: string): void {
        const key = FortiOsTree.bare(id);
        const held = table.entries.get(key);
        const before = held && FortiOsTree.lines(held.block).join("\n");
        const block = table.entry(FortiOsTree.bare(id), !id.startsWith('"'));

        const undo = () => {
            if (before === undefined) table.entries.delete(key);
            else table.entries.set(key, { id, block: FortiOsTree.parse(before) });
        };
        this.levels.push({ name: key, block, undo });
    }
}
