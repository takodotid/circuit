import { MODELS } from "../../config/models";
import type { ProjectModel } from "../../config/models";
import { ConsoleShell } from "../../transport/console";
import { Ssh } from "../../transport/ssh";
import type { LearnedModel, LearnLogin, ReadSession } from "../platform";
import { RouterOsConsole } from "./console";
import type { ConsoleLogin } from "./console";
import { RouterOsSwitchChips } from "./switch-chips";

type FoundPort = { name: string; family: string; position: number; pattern: string; speed: number };

type PortClass = { name: string; first: FoundPort; ports: FoundPort[] };

type Reader = Pick<ReadSession, "run">;

type OpenSession = { session: Reader; end: () => Promise<void> };

/** Reads the hardware of a router that is not in the project, and makes no changes. */
export class RouterOsLearn {
    static readonly RESOURCE = "/system resource print";
    static readonly BOARD = "/system routerboard print";
    static readonly SWITCHES = "/interface ethernet switch print detail";
    static readonly SERIAL_PORTS = "/port print";
    static readonly PORTS = [
        ":foreach p in=[/interface ethernet find] do={",
        ":local m [/interface ethernet monitor $p once as-value];",
        ':put ([/interface ethernet get $p default-name] . "|" . [:tostr ($m->"supported")])',
        "}",
    ].join(" ");

    private static readonly VERSION = "7";
    private static readonly VIRTUAL_BOARD = "CHR";
    private static readonly NO_MENU = "bad command name";

    private static readonly PORT_NAME = /^((?:[a-z]+-)*?(?:q?sfp\d+(?:-dd)?(?=-)|[a-z]+))(-?)(\d+)(?:-(\d+))?$/;
    private static readonly SPEED = /^([\d.]+)([MG])-base/;
    private static readonly MEGABITS: Readonly<Record<string, number>> = { M: 1, G: 1000 };

    private static readonly MANUAL = "Write the model manually, as https://circuit.tako.id/guide/project#a-new-model shows.";

    static async from(login: LearnLogin, sshFlags: string): Promise<LearnedModel> {
        const { session, end } = "console" in login ? await RouterOsLearn.console(login) : await RouterOsLearn.ssh(login, sshFlags);
        try {
            return await RouterOsLearn.read(session);
        } finally {
            await end();
        }
    }

    private static async console(login: ConsoleLogin): Promise<OpenSession> {
        const session = await RouterOsConsole.open(login, ConsoleShell.SETTLE, 1);
        return { session, end: () => session.end() };
    }

    private static async ssh(login: Exclude<LearnLogin, ConsoleLogin>, flags: string): Promise<OpenSession> {
        const client = await Ssh.connect({ ...login, user: `${login.user}${flags}`, password: () => login.password });
        return {
            session: { run: (command, timeout) => Ssh.exec(client, command, timeout) },
            end: async () => void client.end(),
        };
    }

    static async read(session: Reader): Promise<LearnedModel> {
        const resource = await session.run(RouterOsLearn.RESOURCE);
        const version = RouterOsLearn.value(resource, "version")?.split(" ")[0];
        const board = RouterOsLearn.value(resource, "board-name");
        if (!version || !board) throw new Error("The device did not reply as a RouterOS router. `circuit learn` works only with RouterOS.");
        if (version.split(".")[0] !== RouterOsLearn.VERSION)
            throw new Error(`The router runs RouterOS ${version}. Circuit configures only RouterOS ${RouterOsLearn.VERSION}.`);

        const os = `MikroTik RouterOS ${version}`;
        const model = board.startsWith(RouterOsLearn.VIRTUAL_BOARD)
            ? RouterOsLearn.VIRTUAL_BOARD
            : (RouterOsLearn.value(await session.run(RouterOsLearn.BOARD), "model") ?? board);
        if (Object.hasOwn(MODELS.routeros, model)) return { os, model };

        return { os, model, spec: await RouterOsLearn.spec(session) };
    }

    static async spec(session: Reader): Promise<ProjectModel> {
        const classes = RouterOsLearn.classes(await session.run(RouterOsLearn.PORTS));
        const chip = RouterOsLearn.chip(await session.run(RouterOsLearn.SWITCHES));
        const serial = /^\s*\d+\s.*\bserial\d+\b/m.test(await session.run(RouterOsLearn.SERIAL_PORTS));

        return {
            ports: Object.fromEntries(classes.map(({ name, ports }) => [name, ports.length])),
            spelling: Object.fromEntries(classes.map(({ name, first }) => [name, RouterOsLearn.spelling(first)])),
            ...(chip ? { switch_chip: chip } : {}),
            ...(serial ? {} : { serial_console: false as const }),
        };
    }

    private static value(output: string, key: string): string | undefined {
        return new RegExp(`^\\s*${key}:[ \\t]*(\\S.*?)\\s*$`, "m").exec(output)?.[1];
    }

    private static chip(output: string): string | undefined {
        const types = [...new Set([...output.matchAll(/\btype="?([^\s"]+)"?/g)].map((match) => RouterOsSwitchChips.named(match[1]!)))];
        if (types.length > 1)
            throw new Error(`The router has different switch chips: ${types.join(" and ")}. A model has one. ${RouterOsLearn.MANUAL}`);
        if (!types.length && output.trim() && !output.includes(RouterOsLearn.NO_MENU))
            throw new Error(`The router did not show its switch chip: ${output.trim()}`);

        return types[0];
    }

    private static classes(output: string): PortClass[] {
        const found = output
            .split(/\r?\n/)
            .filter((line) => line.trim())
            .flatMap((line) => RouterOsLearn.port(line.trim()));
        if (!found.length) throw new Error(`The router showed no Ethernet ports. ${RouterOsLearn.MANUAL}`);

        const groups = Map.groupBy(found, (port) => `${port.speed} ${port.pattern}`);
        const taken = new Set<string>();
        return [...groups.values()]
            .toSorted(([a], [b]) => b!.speed - a!.speed || Number(b!.family === "ether") - Number(a!.family === "ether"))
            .map((group) => {
                const ports = group.toSorted((a, b) => a.position - b.position);
                const first = ports[0]!;
                const speed = RouterOsLearn.speedName(first.speed);
                const name = taken.has(speed) ? first.family : speed;
                taken.add(name);

                const gap = ports.find((port, index) => port.position !== first.position + index);
                if (gap) throw new Error(`The ${speed} ports of the router are not in sequence at ${gap.name}. ${RouterOsLearn.MANUAL}`);
                return { name, first, ports };
            });
    }

    private static port(line: string): FoundPort[] {
        const [name = "", supported = ""] = line.split("|");
        const match = RouterOsLearn.PORT_NAME.exec(name);
        if (!match) throw new Error(`Circuit does not know the port name ${name}. ${RouterOsLearn.MANUAL}`);

        const [, family = "", hyphen, position, lane] = match;
        if (lane !== undefined && lane !== "1") return [];

        const speeds = supported.split(";").flatMap((mode) => {
            const speed = RouterOsLearn.SPEED.exec(mode);
            return speed ? [Number(speed[1]) * RouterOsLearn.MEGABITS[speed[2]!]!] : [];
        });
        if (!speeds.length) throw new Error(`The router did not show the maximum speed of ${name}. ${RouterOsLearn.MANUAL}`);

        return [
            {
                name,
                family: family.replaceAll("-", ""),
                position: Number(position),
                pattern: `${family}${hyphen}{n}${lane === undefined ? "" : `-${lane}`}`,
                speed: Math.max(...speeds),
            },
        ];
    }

    private static speedName(megabits: number): string {
        const { G } = RouterOsLearn.MEGABITS;
        return megabits >= G! ? `${megabits / G!}g` : `${megabits}m`;
    }

    private static spelling({ pattern, position }: FoundPort): string {
        const offset = position - 1;
        if (!offset) return pattern;
        return pattern.replace("{n}", offset > 0 ? `{n+${offset}}` : `{n${offset}}`);
    }
}
