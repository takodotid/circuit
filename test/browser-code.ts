import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { compileScript, parse } from "vue/compiler-sfc";

type Props = Record<string, unknown>;

export class Node {
    readonly props: Props = {};
    readonly children: Node[] = [];
    parent?: Node;

    constructor(
        readonly tag: string,
        public text = ""
    ) {}

    all(tag: string, name?: string): Node[] {
        const own = this.children.filter((node) => node.tag === tag && (!name || node.classes.includes(name)));
        return [...own, ...this.children.flatMap((node) => node.all(tag, name))];
    }

    get classes(): string[] {
        return String(this.props["class"] ?? "").split(" ");
    }

    get content(): string {
        return [this.text, ...this.children.map((node) => node.content)].join("").trim();
    }

    click(): void {
        (this.props["onClick"] as () => void)();
    }
}

export class BrowserCode {
    private static readonly root = resolve(import.meta.dir, "..");
    private static readonly loaded = new Map<string, Promise<Record<string, unknown>>>();

    static load(file: string): Promise<Record<string, unknown>> {
        const known = BrowserCode.loaded.get(file);
        if (known) return known;

        const loading = BrowserCode.bundle(join(BrowserCode.root, file));
        BrowserCode.loaded.set(file, loading);
        return loading;
    }

    static async render(file: string, props: Props = {}): Promise<Node> {
        const component = (await BrowserCode.load(file))["default"];
        const { createRenderer } = await import(BrowserCode.vue(join(BrowserCode.root, file)));
        const page = new Node("page");
        createRenderer(BrowserCode.nodes).createApp(component, props).mount(page);
        return page;
    }

    private static vue(file: string): string {
        return Bun.resolveSync("vue", dirname(file));
    }

    private static async bundle(file: string): Promise<Record<string, unknown>> {
        const built = await Bun.build({
            entrypoints: [file],
            target: "bun",
            plugins: [
                {
                    name: "components",
                    setup(build) {
                        build.onResolve({ filter: /^vue$/ }, () => ({ path: BrowserCode.vue(file), external: true }));
                        build.onResolve({ filter: /^vitepress$/ }, () => ({ path: "vitepress", namespace: "stub" }));
                        build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
                            contents:
                                "export const withBase = (path) => path; export const useData = () => ({ isDark: { value: false } });",
                            loader: "js",
                        }));
                        build.onLoad({ filter: /\.data\.ts$/ }, async ({ path }) => {
                            const { default: loader } = (await import(path)) as { default: { load: () => unknown } };
                            return { contents: `export const data = ${JSON.stringify(await loader.load())};`, loader: "js" };
                        });
                        build.onLoad({ filter: /\.vue$/ }, async ({ path }) => {
                            const { descriptor } = parse(await Bun.file(path).text(), { filename: path });
                            return { contents: compileScript(descriptor, { id: path, inlineTemplate: true }).content, loader: "ts" };
                        });
                    },
                },
            ],
        });

        const folder = mkdtempSync(join(tmpdir(), "circuit-test-browser-"));
        try {
            const out = join(folder, "code.js");
            await Bun.write(out, built.outputs[0]!);
            return (await import(out)) as Record<string, unknown>;
        } finally {
            rmSync(folder, { recursive: true, force: true });
        }
    }

    private static readonly nodes = {
        createElement: (tag: string) => new Node(tag),
        createText: (text: string) => new Node("#text", text),
        createComment: () => new Node("#comment"),
        setText: (node: Node, text: string) => void (node.text = text),
        setElementText(node: Node, text: string) {
            node.children.length = 0;
            node.text = text;
        },
        insert(node: Node, parent: Node, before?: Node | null) {
            BrowserCode.nodes.remove(node);
            parent.children.splice(before ? parent.children.indexOf(before) : parent.children.length, 0, node);
            node.parent = parent;
        },
        insertStaticContent(text: string, parent: Node, before: Node | null): [Node, Node] {
            const node = new Node("#static", text);
            BrowserCode.nodes.insert(node, parent, before);
            return [node, node];
        },
        remove(node: Node) {
            const place = node.parent?.children.indexOf(node) ?? -1;
            if (place >= 0) node.parent!.children.splice(place, 1);
        },
        parentNode: (node: Node) => node.parent ?? null,
        nextSibling: (node: Node) => node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null,
        patchProp: (node: Node, key: string, _before: unknown, value: unknown) => void (node.props[key] = value),
    };
}
