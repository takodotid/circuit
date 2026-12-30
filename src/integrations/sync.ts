import type { Integrations, Site } from "../config/network";
import type { Device, Secret } from "../model";

export type SyncNetwork = {
    name: string;
    asn?: number;
    sites: Readonly<Record<string, Site>>;
    integrations: Integrations;
    devices: readonly Device[];
    reveal: (secret: Secret) => string;
};

export type SyncChange = {
    sign: "+" | "~" | "-";
    what: string;
    details: string[];
};

export type SyncPlan = {
    changes: SyncChange[];
    summary: string[];
    leftAlone: string[];
};

export type SyncTarget<P extends SyncPlan = SyncPlan> = {
    readonly name: string;
    readonly heading: string;
    readonly where: string;
    plan(): Promise<P>;
    send(plan: P): Promise<void>;
};
