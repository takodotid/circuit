import type { Neighbor } from "../core/cabling";
import type { Console, Device, Finding } from "../model";
import type { ConsoleDialect, ConsoleSession } from "../transport/console";
import type { WaitLimits } from "./bgp-wait";
import type { ProjectModel } from "../config/models";

export type Step = { title: string; show: string[]; send: string[] };

export type Plan = { steps: Step[]; problems: string[] };

export type ApplyOptions = {
    secrets: boolean;
    rollback: number;
    console?: boolean;
    experimental?: boolean;
};

export type ReadOptions = Pick<ApplyOptions, "console">;

export type NeighborOptions = ReadOptions & {
    session?: ReadSession;
};

export type ExecContext = { vdom: string } | { global: true };

export type SessionOptions = ReadOptions & {
    context?: ExecContext;
};

export type ReadSession = {
    /** At `timeout`, an SSH command gives its output, and a shell command stops with an error. */
    run(command: string, timeout?: number): Promise<string>;
    close(): void;
};

export type HealthOptions = ReadOptions & {
    bgp?: WaitLimits;
};

export type HealthCheck = {
    run(): Promise<string[]>;
};

export type BgpSession = {
    neighbor: string;
    remote: string;
    established: boolean;
    prefixes: string;
    uptime: string;
    reason?: string;
    limit?: BgpLimit;
};

export type BgpLimit = { max?: number; stopped?: string; stoppedAt?: number };

export type BgpLogLine = { at: string; message: string };

export type OsSupport = {
    name: string;
    versions: string;
    testedOn: string;
    checked: boolean;
};

export type Tool = "bgp" | "health";

export type LearnLogin = { user: string; password: string } & (
    { host: string; port: number } | { console: Console; opened?: ConsoleSession }
);

/** `unsupported` gives the cause if the adapter cannot configure this device. */
export type LearnedModel = { os: string; model: string; spec?: ProjectModel; unsupported?: string };

export type HardwareReader = {
    command: string;
    answer: RegExp;
    read(session: ReadSession, answer: string): Promise<LearnedModel>;
};

export type SwitchRules = {
    count: number;
    ranges: number;
};

export abstract class Platform {
    abstract readonly name: string;
    abstract readonly os: OsSupport;
    abstract readonly extension: string;
    readonly console: ConsoleDialect | undefined = undefined;
    readonly experimentalTools: readonly Tool[] = [];
    abstract unsupported(device: Device): string[];
    experimental?(device: Device): string[];
    checks?(device: Device): Finding[];
    switchRules?(device: Device): SwitchRules;
    abstract render(device: Device): string;
    abstract read(device: Device, network: readonly Device[], options?: ReadOptions): Promise<string>;
    neighbors?(device: Device, network: readonly Device[], options?: NeighborOptions): Promise<Neighbor[]>;
    moduleWarnings?(device: Device, session: ReadSession): Promise<string[]>;
    abstract plan(desired: string, current: string, options: ApplyOptions): Plan;
    applyProblem?(options: ApplyOptions): string | undefined;
    abstract apply(device: Device, network: readonly Device[], plan: Plan, options: ApplyOptions): Promise<void>;
    abstract readOnly(command: string): boolean;
    learn?(login: LearnLogin): Promise<LearnedModel>;
    readonly hardware: HardwareReader | undefined = undefined;
    contextProblem?(device: Device, context: ExecContext): string | undefined;
    fromFile?(text: string): string;
    abstract session(device: Device, options?: SessionOptions): Promise<ReadSession>;
    scrubOutput?(text: string, command?: string): string;
    bgpSessions?(device: Device, session: ReadSession): Promise<BgpSession[]>;
    bgpLog?(session: ReadSession, minutes: number): Promise<BgpLogLine[]>;
    bgpClearLimit?(session: ReadSession, sessions: readonly BgpSession[]): Promise<void>;
    health?(device: Device, plan: Plan, options?: HealthOptions): Promise<HealthCheck>;
}
