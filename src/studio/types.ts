import type { Graph } from "../core/graph";
import type { Device, Finding } from "../model";

export type StudioNetwork = {
    name: string;
    asn?: number;
    sites: Record<string, { description?: string; number?: number }>;
    devices: string[];
    secretsFile: string;
    secrets: string[];
};

export type AddressRow = {
    device: string;
    holder: string;
    address: string;
    prefix: string;
    family: "ipv4" | "ipv6";
    peer?: string;
    vrf?: string;
};

export type AddressReport = {
    spaces: {
        prefix: string;
        owner: string;
        segments: AddressSegment[];
        blocks: AddressBlock[];
        free: string[];
    }[];
    elsewhere: { segments: AddressSegment[]; blocks: AddressBlock[] };
};

export type AddressSegment = {
    prefix: string;
    uses: { address: string; what: string }[];
    /** The number of free addresses, as text. */
    free: string;
    next?: string;
};

export type AddressBlock = { prefix: string; what: string };

export type Session = {
    device: string;
    name: string;
    address: string;
    group?: string;
    remoteAs?: number;
    role?: string;
    import?: string;
    export?: string;
    description?: string;
    far?: string;
    oneSided?: true;
};

export type Cable = {
    device: string;
    port: string;
    farDevice: string;
    farPort?: string;
    lag?: string;
    farLag?: string;
    description?: string;
    through?: string;
    vlans: string[];
    oneSided?: true;
};

export type StudioData = {
    project: string;
    networks: StudioNetwork[];
    devices: Device[];
    files: Record<string, string>;
    ports: Record<string, string[]>;
    portNamesOnDevice: Record<string, Record<string, string>>;
    portSpeeds: Record<string, Record<string, readonly string[]>>;
    /** The config of each device, or the cause if Circuit cannot render it. */
    rendered: Record<string, string>;
    findings: Finding[];
    graph: Graph;
    addresses: AddressRow[];
    addressSpace: AddressReport;
    sessions: Session[];
    cables: Cable[];
    secrets: string[];
};

export type StudioError = { error: string };

export type Commit = {
    commit: string;
    short: string;
    author: string;
    date: string;
    subject: string;
};

export type SecretEntry = {
    name: string;
    kind: "encrypted" | "1password" | "empty" | "not encrypted" | "missing";
    ciphertext?: string;
    onePassword?: { vault: string; item: string; field: string };
    needed: boolean;
};

export type SecretsFileListing = {
    file: string;
    entries: SecretEntry[];
};

export type SecretsListing = { files: SecretsFileListing[] };

export type LiveRead = {
    device: string;
    running: string;
    rendered: string;
    steps: { title: string; show: string[] }[];
    problems: string[];
    readAt: string;
};
