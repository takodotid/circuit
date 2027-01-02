import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { Rename } from "./rename";

/** A copy of a project and of the files that it imports, in the same folders. */
export class ProjectCopy {
    private static readonly SOURCE = /\.(ts|mts|cts|js|mjs|cjs|json)$/;
    private static readonly SCRIPT = /\.(ts|mts|cts|js|mjs|cjs)$/;
    private static readonly FOLDERS_TO_SKIP = new Set(["node_modules", ".git", ".circuit", "dist"]);

    private readonly top: string;
    private readonly folder = realpathSync(mkdtempSync(join(tmpdir(), "circuit-ports-")));
    readonly root: string;

    constructor(project: string) {
        const outside = ProjectCopy.importsOutside(project);
        this.top = ProjectCopy.above(project).find((folder) => outside.every((file) => ProjectCopy.isInside(folder, file)))!;
        this.root = this.placeOf(project);

        cpSync(project, this.root, {
            recursive: true,
            filter: (path) =>
                path === project ||
                (statSync(path).isDirectory() ? !ProjectCopy.FOLDERS_TO_SKIP.has(basename(path)) : ProjectCopy.SOURCE.test(extname(path))),
        });
        for (const file of outside) cpSync(file, this.placeOf(file));
        this.linkPackages([project, ...outside.map((file) => dirname(file))]);
    }

    remove(): void {
        rmSync(this.folder, { recursive: true, force: true });
    }

    withOriginalPaths(text: string): string {
        const top = this.top.endsWith(sep) ? this.top : this.top + sep;
        return text.replaceAll(this.folder + sep, () => top).replaceAll(this.folder, () => this.top);
    }

    private placeOf(path: string): string {
        return join(this.folder, relative(this.top, path));
    }

    private linkPackages(folders: readonly string[]): void {
        const inside = folders.flatMap((folder) => ProjectCopy.above(folder).filter((each) => ProjectCopy.isInside(this.top, each)));
        const nearest = ProjectCopy.above(this.top).find((folder) => existsSync(join(folder, "node_modules")));

        for (const folder of new Set(inside)) ProjectCopy.link(folder, this.placeOf(folder));
        if (nearest) ProjectCopy.link(nearest, this.folder);
    }

    private static link(from: string, to: string): void {
        const packages = join(from, "node_modules");
        if (!existsSync(packages) || existsSync(join(to, "node_modules"))) return;
        mkdirSync(to, { recursive: true });
        symlinkSync(packages, join(to, "node_modules"), "junction");
    }

    private static above(folder: string): string[] {
        const parent = dirname(folder);
        return parent === folder ? [folder] : [folder, ...ProjectCopy.above(parent)];
    }

    private static isInside(folder: string, path: string): boolean {
        return relative(folder, path).split(sep)[0] !== "..";
    }

    private static importsOutside(project: string): string[] {
        const files = new Set(Rename.sources(project).map((file) => join(project, file)));
        for (const file of files) for (const imported of ProjectCopy.relativeImportsOf(file)) files.add(imported);
        return [...files].filter((file) => !ProjectCopy.isInside(project, file));
    }

    private static relativeImportsOf(file: string): string[] {
        if (!ProjectCopy.SCRIPT.test(file)) return [];
        try {
            const imports = new Bun.Transpiler({ loader: "ts" }).scanImports(readFileSync(file, "utf8"));
            return imports.flatMap(({ path }) => (path.startsWith(".") ? ProjectCopy.found(dirname(file), path) : []));
        } catch {
            return [];
        }
    }

    private static found(folder: string, specifier: string): string[] {
        try {
            const name = basename(Bun.resolveSync(specifier, folder));
            const written = resolve(folder, specifier);
            return [join(dirname(written), name), join(written, name)].filter((path) => existsSync(path)).slice(0, 1);
        } catch {
            return [];
        }
    }
}
