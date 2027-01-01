import type * as Circuit from "./index";

declare global {
    /**
     * A network. Write it in `circuit.ts`, at the root of the project: `export const as64500 = circuit({ asn, prefixes, sites, checks, integrations })`. Give it the name of its AS. If you have more than one network, write one `circuit()` for each.
     *
     * Write each device in a file in `sites/`: `as64500.device({ name, include: [sources], ... })`. The types of the device come from the network.
     */
    const circuit: typeof Circuit.circuit;
    /** An adapter for an OS that Circuit does not have: `export const nxos = adapter({ name: "nxos", ... })`. Put it in the `adapters` of `circuit()`. */
    const adapter: typeof Circuit.adapter;
    /** A part that you write in one file and use in a different file: `part("device", {...})`, or a list of rules such as `part("filter", [...])`. */
    const part: typeof Circuit.part;
    /** Joins items into one list or one map. The field that contains the result selects between the two. */
    const merge: typeof Circuit.merge;
    /** A value that you write one time. Its type is the exact value that you wrote. */
    const literal: typeof Circuit.literal;
    /** A secret, by its name. Circuit reads the value when it connects to the device. */
    const secret: typeof Circuit.secret;
    /** A secret in a file. Circuit reads the file when it connects to the device. */
    const secretFile: typeof Circuit.secretFile;
    /** An address set. Circuit fills it with the addresses of all BGP neighbors of the device. */
    const bgpNeighbors: typeof Circuit.bgpNeighbors;
    /** Values that are the same in all networks. Each value comes from a public standard. */
    const presets: typeof Circuit.presets;
    /** Address functions for your checks (RFC 4632, RFC 4291): `address.contains`, `.overlaps`, `.family`, `.host`, `.first`, `.last`. */
    const address: typeof Circuit.address;
}

export {};
