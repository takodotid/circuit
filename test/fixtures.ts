import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Utils } from "../src/core/utils";
import type { Device } from "../src/model";
import { Project } from "../src/project";

/** The devices of the Circuit 0.x examples in the v1 model, each with its render from 0.x. */
export class Fixtures {
    static readonly FOLDER = join(import.meta.dir, "fixtures", "v0");

    static names(): string[] {
        return readdirSync(Fixtures.FOLDER)
            .filter((file) => file.endsWith(".v1.json"))
            .map((file) => file.replace(/\.v1\.json$/, ""))
            .sort();
    }

    static device(name: string): Device {
        Utils.root = Fixtures.FOLDER;
        return JSON.parse(readFileSync(join(Fixtures.FOLDER, `${name}.v1.json`), "utf8")) as Device;
    }

    static render(name: string): string {
        return readFileSync(join(Fixtures.FOLDER, `${name}.render.txt`), "utf8");
    }

    static unsupported(name: string): string[] {
        return JSON.parse(readFileSync(join(Fixtures.FOLDER, `${name}.unsupported.json`), "utf8")) as string[];
    }

    static ofPlatform(platform: string): string[] {
        return Fixtures.names().filter((name) => Fixtures.device(name).platform === platform);
    }

    static async example(name: string): Promise<Record<string, Device>> {
        const folder = mkdtempSync(join(tmpdir(), `circuit-${name}-`));
        try {
            cpSync(join(import.meta.dir, "..", "examples", name), folder, { recursive: true });
            const [network] = (await Project.read(folder)).networks;
            return network!.devices;
        } finally {
            rmSync(folder, { recursive: true, force: true });
        }
    }
}
