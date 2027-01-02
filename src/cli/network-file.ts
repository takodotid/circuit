import type { ProjectModel } from "../config/models";
import { Format } from "./format";
import { Ui } from "./ui";

type Node = { type: string; range: [number, number]; [field: string]: unknown };

type Network = { name: string; settings: Node };

export type AddedModel = { platform: string; model: string; spec: ProjectModel };

/** Adds a model or an adapter to the text of `circuit.ts`, and keeps all other text. */
export class NetworkFile {
    static readonly NAME = "circuit.ts";

    private static readonly INDENT = 4;

    private static readonly PLAIN_KEY = /^[A-Za-z_$][\w$]*$/;

    private static readonly REST_OF_LINE = /^\s*,[^\S\n]*(?:\/\/[^\n]*|\/\*[^\n]*?\*\/)?/;

    private constructor(
        private readonly text: string,
        private readonly found: readonly Network[]
    ) {}

    static read(text: string): NetworkFile {
        return new NetworkFile(text, NetworkFile.networksIn(Format.syntaxTree(text), "default"));
    }

    static source({ platform, model, spec }: AddedModel): string {
        return NetworkFile.entries({ models: { [platform]: { [model]: spec } } }, 1);
    }

    get networks(): string[] {
        return this.found.map(({ name }) => name);
    }

    async select(): Promise<string | undefined> {
        const names = this.networks;
        if (names.length < 2) return names[0];
        return Ui.select(
            "Select the network of the device.",
            names.map((name) => ({ value: name, label: name }))
        );
    }

    has(network: string, { platform, model }: AddedModel): boolean {
        return Boolean(NetworkFile.value(this.settings(network), "models", platform, model));
    }

    /** Gives `undefined` if the file gets its models from a different file. */
    with(network: string, { platform, model, spec }: AddedModel): string | undefined {
        const path = ["models", platform, model];
        let object = this.settings(network);
        let depth = 0;
        for (const key of path) {
            const inner = NetworkFile.value(object, key);
            if (!inner) break;
            object = inner;
            depth++;
        }

        const added = path.slice(depth).reduceRight<object>((inner, key) => ({ [key]: inner }), spec);
        return this.insert(object, added, depth + 1);
    }

    /** Gives `undefined` if Circuit cannot change the list of adapters. */
    withAdapter(network: string, variable: string, file: string): string | undefined {
        const settings = this.settings(network);
        const list = NetworkFile.value(settings, "adapters");
        const added = list ? this.appended(list, variable) : this.insertText(settings, `adapters: [${variable}],`, 1);
        return added === undefined ? undefined : `import { ${variable} } from "${file}";\n${added}`;
    }

    private appended(list: Node, variable: string): string | undefined {
        if (list.type !== "ArrayExpression") return undefined;
        const last = (list["elements"] as Node[]).at(-1);
        return last ? this.at(last.range[1], `, ${variable}`) : this.at(list.range[0] + 1, variable);
    }

    private settings(network: string): Node {
        const found = this.found.find(({ name }) => name === network);
        if (!found) throw new Error(`${NetworkFile.NAME} has no network ${network}.`);
        return found.settings;
    }

    private insert(object: Node, value: object, depth: number): string | undefined {
        return this.insertText(object, NetworkFile.entries(value, depth).trimStart(), depth);
    }

    private insertText(object: Node, text: string, depth: number): string | undefined {
        if (object.type !== "ObjectExpression") return undefined;

        const last = (object["properties"] as Node[]).at(-1);
        const entries = `\n${NetworkFile.margin(depth)}${text}`;
        if (!last) return this.at(object.range[0] + 1, `${entries}\n${NetworkFile.margin(depth - 1)}`);

        const comma = NetworkFile.REST_OF_LINE.exec(this.text.slice(last.range[1]));
        if (comma) return this.at(last.range[1] + comma[0].length, entries);
        return this.at(last.range[1], `,${entries}`);
    }

    private at(position: number, added: string): string {
        return this.text.slice(0, position) + added + this.text.slice(position);
    }

    private static networksIn(value: unknown, name: string): Network[] {
        if (Array.isArray(value)) return value.flatMap((item) => NetworkFile.networksIn(item, name));
        if (!NetworkFile.isNode(value)) return [];

        const [settings] = (value["arguments"] as Node[] | undefined) ?? [];
        const called = (value["callee"] as Node | undefined)?.["name"];
        if (value.type === "CallExpression" && called === "circuit" && settings?.type === "ObjectExpression") return [{ name, settings }];

        const declared = value.type === "VariableDeclarator" ? String((value["id"] as Node)["name"]) : name;
        return Object.entries(value).flatMap(([field, inner]) => (field === "tokens" ? [] : NetworkFile.networksIn(inner, declared)));
    }

    private static isNode(value: unknown): value is Node {
        return typeof value === "object" && value !== null && "type" in value && "range" in value;
    }

    private static value(object: Node, ...path: string[]): Node | undefined {
        const [key, ...rest] = path;
        if (key === undefined) return object;
        if (object.type !== "ObjectExpression") return undefined;

        const property = (object["properties"] as Node[]).find((each) => NetworkFile.keyOf(each) === key);
        return property && NetworkFile.value(property["value"] as Node, ...rest);
    }

    private static keyOf(property: Node): string | undefined {
        const key = property["key"] as Node | undefined;
        return key && !property["computed"] ? String(key["name"] ?? key["value"]) : undefined;
    }

    private static margin(depth: number): string {
        return " ".repeat(NetworkFile.INDENT * depth);
    }

    private static entries(value: object, depth: number): string {
        const margin = NetworkFile.margin(depth);
        return Object.entries(value)
            .map(([key, inner]) => `${margin}${NetworkFile.key(key)}: ${NetworkFile.literal(inner, depth)},`)
            .join("\n");
    }

    private static literal(value: unknown, depth: number): string {
        if (Array.isArray(value)) return `[${value.map((item) => JSON.stringify(item)).join(", ")}]`;
        if (typeof value !== "object" || value === null) return JSON.stringify(value);

        const nested = Object.values(value).some((inner) => typeof inner === "object" && !Array.isArray(inner));
        if (nested) return `{\n${NetworkFile.entries(value, depth + 1)}\n${NetworkFile.margin(depth)}}`;
        return `{ ${Object.entries(value)
            .map(([key, inner]) => `${NetworkFile.key(key)}: ${NetworkFile.literal(inner, depth)}`)
            .join(", ")} }`;
    }

    private static key(key: string): string {
        return NetworkFile.PLAIN_KEY.test(key) ? key : JSON.stringify(key);
    }
}
