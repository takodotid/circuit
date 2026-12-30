import { join } from "node:path";
import ts from "typescript-6";
import type { FieldTree, PackedFieldDocs } from "./app/src/lib/field-docs.ts";

export class FieldDocsReader {
    private static readonly MAX_DEPTH = 12;

    /** Reads the documentation of each field, with `*` in its path for a name or a list item. */
    static read(configFolder = join(import.meta.dirname, "..", "config")): Record<string, string> {
        const file = join(configFolder, "device.ts");
        const program = ts.createProgram([file], {
            target: ts.ScriptTarget.ESNext,
            module: ts.ModuleKind.ESNext,
            moduleResolution: ts.ModuleResolutionKind.Bundler,
            strict: true,
            noEmit: true,
            skipLibCheck: true,
            types: [],
        });
        const checker = program.getTypeChecker();

        const source = program.getSourceFile(file);
        const module = source && checker.getSymbolAtLocation(source);
        const device = module && checker.getExportsOfModule(module).find((symbol) => symbol.name === "AnyDevice");
        if (!device) throw new Error(`${file} has no type AnyDevice.`);

        const docs: Record<string, string> = {};
        FieldDocsReader.walk(checker, checker.getDeclaredTypeOfSymbol(device), "", docs, []);
        return docs;
    }

    private static shapes(checker: ts.TypeChecker, type: ts.Type): { type: ts.Type; stars: string }[] {
        const members = type.isUnion() ? type.types : [type];

        return members.flatMap((member) => {
            if (member.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)) return [];
            if (checker.isArrayType(member) || checker.isTupleType(member)) {
                const items = checker.getTypeArguments(member as ts.TypeReference);
                return items
                    .flatMap((item) => FieldDocsReader.shapes(checker, item))
                    .map((shape) => ({ ...shape, stars: `${shape.stars}.*` }));
            }
            if (!(member.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) || member.getCallSignatures().length) return [];

            const byName = checker.getIndexInfoOfType(member, ts.IndexKind.String);
            if (byName && !checker.getPropertiesOfType(member).length)
                return FieldDocsReader.shapes(checker, byName.type).map((shape) => ({ ...shape, stars: `${shape.stars}.*` }));

            return [{ type: member, stars: "" }];
        });
    }

    private static walk(checker: ts.TypeChecker, type: ts.Type, path: string, docs: Record<string, string>, seen: ts.Type[]): void {
        if (seen.includes(type) || seen.length > FieldDocsReader.MAX_DEPTH) return;

        for (const property of checker.getPropertiesOfType(type)) {
            const at = path ? `${path}.${property.name}` : property.name;
            const doc = ts.displayPartsToString(property.getDocumentationComment(checker)).replace(/\s+/g, " ").trim();
            if (doc && !docs[at]?.includes(doc)) docs[at] = docs[at] ? `${docs[at]} ${doc}` : doc;

            const value = checker.getNonNullableType(checker.getTypeOfSymbol(property));
            for (const shape of FieldDocsReader.shapes(checker, value))
                FieldDocsReader.walk(checker, shape.type, `${at}${shape.stars}`, docs, [...seen, type]);
        }
    }

    static pack(docs: Readonly<Record<string, string>>): PackedFieldDocs {
        const texts: string[] = [];
        const tree: Record<string, FieldTree> = {};

        for (const [path, doc] of Object.entries(docs)) {
            if (/\.secret(_file)?$/.test(path)) continue;

            if (!texts.includes(doc)) texts.push(doc);
            let children = tree;
            let node: FieldTree | undefined;
            for (const part of path.split(".")) {
                node = children[part] ?? [-1];
                children[part] = node;
                node[1] ??= {};
                children = node[1];
            }
            if (node) node[0] = texts.indexOf(doc);
        }

        const prune = (node: FieldTree): void => {
            if (!node[1]) return;
            if (!Object.keys(node[1]).length) node.length = 1;
            else Object.values(node[1]).forEach(prune);
        };
        Object.values(tree).forEach(prune);

        return { docs: texts, tree };
    }
}
