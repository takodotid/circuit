import { isDeepStrictEqual } from "node:util";
import { MODELS, numbersIn, PORT_SPEEDS, portsOf, projectModelKey, projectModels, rangeOf, spell } from "../config/models";
import type { ForPorts, PortNumbers, PortSpeed, ProjectModel, ProjectModels } from "../config/models";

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

        const { ports, spelling, speeds = {} } = spec;
        if (!ports || !spelling)
            return [": Write ports, with the number of ports of each type, and spelling, with their names on the device."];

        return [
            ...Object.entries(ports).flatMap(([kind, range]) => ProjectModelList.portProblems(kind, range, spelling)),
            ...Object.entries(spelling).flatMap(([kind, names]) => ProjectModelList.nameProblems(kind, names, ports)),
            ...Object.entries(speeds).flatMap(([kind, values]) => ProjectModelList.speedProblems(kind, values, ports)),
        ];
    }

    private static portProblems(kind: string, range: PortNumbers, spelling: ProjectModel["spelling"]): string[] {
        const { first, count } = rangeOf(range);
        if (!Number.isInteger(first) || first < 0 || !Number.isInteger(count) || count < 1)
            return [
                `.ports.${kind} ${JSON.stringify(range)}: Write the number of ports, 1 or more, or the first and the last number, such as { from: 0, to: 47 }.`,
            ];
        return kind in spelling ? [] : [`.ports.${kind}: spelling does not have this type. Write the port name of the platform there.`];
    }

    private static nameProblems(kind: string, names: ForPorts<string>, ports: ProjectModel["ports"]): string[] {
        const where = `.spelling.${kind}`;
        if (kind.includes("-")) return [`${where}: The name of a type cannot have a hyphen. Write a type of port, such as \`sfp\`.`];
        if (!(kind in ports)) return [`${where}: ports does not have this type. Add it to ports, or remove it here.`];

        const values = typeof names === "string" ? [{ name: names, where, count: rangeOf(ports[kind]!).count }] : undefined;
        const ranges = Object.entries(names).map(([range, name]) => {
            const { from = 0, to = 0 } = numbersIn(range) ?? {};
            return { name, where: `${where}.${range}`, count: to - from + 1 };
        });
        return [
            ...(values ? [] : ProjectModelList.rangeProblems(where, Object.keys(names), ports[kind]!)),
            ...(values ?? ranges).flatMap(({ name, where: at, count }) =>
                count === 1 || /\{n([+-]\d+)?\}/.test(name)
                    ? []
                    : [`${at}: The name must have {n}, the number of the port. An example is \`ether{n}\`.`]
            ),
        ];
    }

    private static speedProblems(kind: string, values: ForPorts<readonly PortSpeed[]>, ports: ProjectModel["ports"]): string[] {
        const where = `.speeds.${kind}`;
        if (!(kind in ports)) return [`${where}: ports does not have this type. Add it to ports, or remove it here.`];

        const lists: readonly (readonly string[])[] = Array.isArray(values) ? [values] : Object.values(values);
        const ranges = Array.isArray(values) ? [] : ProjectModelList.rangeProblems(where, Object.keys(values), ports[kind]!);
        const wrong = lists.flat().filter((speed) => !PORT_SPEEDS.some((known) => known === speed));
        return [...ranges, ...wrong.map((speed) => `${where} ${speed}: Write one of ${PORT_SPEEDS.join(", ")}.`)];
    }

    /** Each port must be in one range, because a port without a range has no name on the device. */
    private static rangeProblems(where: string, ranges: readonly string[], ports: PortNumbers): string[] {
        const { first, count } = rangeOf(ports);
        const numbers = ranges.flatMap((range) => {
            const { from = 0, to = -1 } = numbersIn(range) ?? {};
            return Array.from({ length: Math.max(0, to - from + 1) }, (_, index) => from + index);
        });
        const complete = numbers.length === count && new Set(numbers).size === count && Math.min(...numbers) === first;
        if (complete && Math.max(...numbers) === first + count - 1) return [];
        return [`${where}: Write each number from ${first} to ${first + count - 1} in one range, such as "1-24" and "25-48".`];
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
