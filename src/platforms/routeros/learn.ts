import { MODELS } from "../../config/models";
import type { ProjectModel } from "../../config/models";
import { ConsoleShell } from "../../transport/console";
import { Ssh } from "../../transport/ssh";
import type { LearnedModel, LearnLogin, ReadSession } from "../platform";
import { LearnedPorts } from "../learned-ports";
import type { FoundPort } from "../learned-ports";
import { RouterOsConsole } from "./console";
import type { ConsoleLogin } from "./console";
import { RouterOsSwitchChips } from "./switch-chips";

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

    private static readonly COPPER = "ether";
    private static readonly PORT_NAME = /^((?:[a-z]+-)*?(?:q?sfp\d+(?:-dd)?(?=-)|[a-z]+))(-?)(\d+)(?:-(\d+))?$/;

    static async from(login: LearnLogin, sshFlags: string): Promise<LearnedModel> {
        const { session, end } = "console" in login ? await RouterOsLearn.console(login) : await RouterOsLearn.ssh(login, sshFlags);
        try {
            return await RouterOsLearn.read(session);
        } finally {
            await end();
        }
    }

    private static async console(login: ConsoleLogin): Promise<OpenSession> {
        const session = await RouterOsConsole.open(login, ConsoleShell.SETTLE);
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
        if (!version || !board) throw new Error("The device did not reply as a RouterOS router.");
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
        const found = (await session.run(RouterOsLearn.PORTS)).split(/\r?\n/).filter((line) => line.trim());
        const classes = LearnedPorts.classes(found.flatMap((line) => RouterOsLearn.port(line.trim())));
        const chip = RouterOsLearn.chip(await session.run(RouterOsLearn.SWITCHES));
        const serial = /^\s*\d+\s.*\bserial\d+\b/m.test(await session.run(RouterOsLearn.SERIAL_PORTS));

        return {
            ...classes,
            ...(chip ? { switch_chip: chip } : {}),
            ...(serial ? {} : { serial_console: false as const }),
        };
    }

    private static value(output: string, key: string): string | undefined {
        return new RegExp(`^\\s*${key}:[ \\t]*(\\S.*?)\\s*$`, "m").exec(output)?.[1];
    }

    private static chip(output: string): string | undefined {
        const types = [...new Set([...output.matchAll(/\btype="?([^\s"]+)"?/g)].map((match) => RouterOsSwitchChips.named(match[1]!)))];
        if (types.length > 1) throw LearnedPorts.stop(`The router has different switch chips: ${types.join(" and ")}. A model has one.`);
        if (!types.length && output.trim() && !output.includes(RouterOsLearn.NO_MENU))
            throw new Error(`The router did not show its switch chip: ${output.trim()}`);

        return types[0];
    }

    private static kindOf(family: string): string {
        if (family === RouterOsLearn.COPPER) return "rj45";
        const cage = /^(?:o|q)?sfp/.exec(family)?.[0];
        return cage === "qsfp" && family.includes("-dd") ? "qsfpdd" : (cage ?? family.replaceAll("-", ""));
    }

    private static port(line: string): FoundPort[] {
        const [name = "", supported = ""] = line.split("|");
        const match = RouterOsLearn.PORT_NAME.exec(name);
        if (!match) throw LearnedPorts.stop(`Circuit does not know the port name ${name}.`);

        const [, family = "", hyphen, position, lane] = match;
        if (lane !== undefined && lane !== "1") return [];

        const speeds = supported.split(";").flatMap((mode) => {
            const speed = mode.includes("-base") ? LearnedPorts.megabitsOf(mode) : undefined;
            return speed ? [speed] : [];
        });
        if (!speeds.length) throw LearnedPorts.stop(`The router did not show the maximum speed of ${name}.`);

        return [
            {
                name,
                family: family.replaceAll("-", ""),
                position: Number(position),
                pattern: `${family}${hyphen}{n}${lane === undefined ? "" : `-${lane}`}`,
                speed: Math.max(...speeds),
                speeds: [...new Set(speeds)].toSorted((a, b) => a - b).map((speed) => LearnedPorts.speedName(speed)),
                kind: RouterOsLearn.kindOf(family),
                numbered_as_front: true,
            },
        ];
    }
}
