import { isDeepStrictEqual } from "node:util";
import { MODELS, portsOf, projectModelKey, projectModels, rangeOf, spell } from "../config/models";
import type { ProjectModel, ProjectModels } from "../config/models";

/** The models that `circuit()` adds to the models of Circuit. */
export class ProjectModelList {
    static clear(): void {
        projectModels.clear();
    }

    static add(models: ProjectModels | undefined): string[] {
        const builtIn: Record<string, object> = MODELS;

        return Object.entries(models ?? {})
            .filter(([platform]) => builtIn[platform])
            .flatMap(([platform, specs]) => ProjectModelList.addOf(platform, specs, `models.${platform}`));
    }

    static addOf(platform: string, specs: Readonly<Record<string, ProjectModel>> | undefined, label: string): string[] {
        return Object.entries(specs ?? {}).flatMap(([model, spec]) => {
            const problems = ProjectModelList.problemsOf(platform, model, spec);
            if (!problems.length) {
                projectModels.set(projectModelKey(platform, model), spec);
                problems.push(...ProjectModelList.sharedNames(platform, model));
            }

            return problems.map((problem) => `${label}.${model}${problem}`);
        });
    }

    private static problemsOf(platform: string, model: string, spec: ProjectModel): string[] {
        const builtIn: Record<string, object> = MODELS;
        if (Object.hasOwn(builtIn[platform] ?? {}, model)) return [": Circuit has this model. Remove it from models."];

        const added = projectModels.get(projectModelKey(platform, model));
        if (added && !isDeepStrictEqual(added, spec))
            return [": A different network of this project has other data for this model. Write the same data."];

        const { ports, spelling } = spec;
        if (!ports || !spelling)
            return [": Write ports, with the number of ports in each class, and spelling, with their names on the device."];

        const patterns = Object.entries(spelling).flatMap(([kind, pattern]) => {
            if (kind.includes("-")) return [`.spelling.${kind}: The name of a class cannot have a hyphen. Write a speed, such as 10g.`];
            if (!(kind in ports && rangeOf(ports[kind]!).count === 1) && !/\{n([+-]\d+)?\}/.test(pattern))
                return [`.spelling.${kind}: The name must have {n}, the number of the port. An example is ether{n}.`];
            return !(kind in ports) ? [`.spelling.${kind}: ports does not have this class. Add it to ports, or remove it here.`] : [];
        });
        const counts = Object.entries(ports).flatMap(([kind, range]) => {
            const { first, count } = rangeOf(range);
            if (!Number.isInteger(first) || first < 0 || !Number.isInteger(count) || count < 1)
                return [
                    `.ports.${kind} ${JSON.stringify(range)}: Write the number of ports, 1 or more, or the first and the last number, such as { from: 0, to: 47 }.`,
                ];
            return kind in spelling
                ? []
                : [`.ports.${kind}: spelling does not have this class. Write the port name of the platform there.`];
        });

        return [...counts, ...patterns];
    }

    private static sharedNames(platform: string, model: string): string[] {
        const names = Map.groupBy(portsOf(platform, model), (port) => spell(platform, model, port));

        return [...names].flatMap(([name, ports]) =>
            ports.length > 1
                ? [`.spelling: The ports ${ports.join(" and ")} have the same name on the device, ${name}. Correct the spelling.`]
                : []
        );
    }
}
