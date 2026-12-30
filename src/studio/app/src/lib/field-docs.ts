export type FieldTree = [number, Record<string, FieldTree>?];

export type PackedFieldDocs = { docs: string[]; tree: Record<string, FieldTree> };

declare const __FIELD_DOCS__: PackedFieldDocs | undefined;

export class FieldDocs {
    private static builtIntoPage(): PackedFieldDocs {
        return typeof __FIELD_DOCS__ === "undefined" ? { docs: [], tree: {} } : __FIELD_DOCS__;
    }

    static find(path: string, packed: PackedFieldDocs = FieldDocs.builtIntoPage()): string | undefined {
        let children: Record<string, FieldTree> | undefined = packed.tree;
        let node: FieldTree | undefined;

        for (const part of path.split(".")) {
            node = children?.[part] ?? children?.["*"];
            if (!node) return undefined;
            children = node[1];
        }

        return node && node[0] >= 0 ? packed.docs[node[0]] : undefined;
    }

    static column(label: string, path: string): { label: string; doc?: string } {
        const doc = FieldDocs.find(path);
        return doc ? { label, doc } : { label };
    }
}
