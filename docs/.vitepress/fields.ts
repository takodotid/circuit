import { fileURLToPath } from "node:url";
import { FieldDocsReader } from "../../src/studio/field-docs.ts";

const GROUPS = [
    { group: "device", title: "Device", holds: "the name, the model, and the connection of a device" },
    { group: "system", title: "System", holds: "users, DNS, NTP, logs, certificates, and other settings of the device" },
    { group: "management", title: "Management", holds: "the services that give persons and tools access to the device" },
    { group: "monitoring", title: "Monitoring", holds: "SNMP, syslog, flow export, and probes" },
    { group: "interfaces", title: "Interfaces", holds: "ports, LAGs, VLAN interfaces, loopbacks, and tunnels" },
    { group: "switching", title: "Switching", holds: "VLANs, spanning tree, LLDP, and switch ACLs" },
    { group: "routing", title: "Routing", holds: "static routes, BGP, OSPF, IS-IS, MPLS, VRFs, and route policies" },
    { group: "firewall", title: "Firewall", holds: "filters, NAT, address sets, and flood limits" },
    { group: "qos", title: "Quality of service", holds: "marking, classes, and schedulers" },
    { group: "services", title: "Services", holds: "DHCP, PPPoE, remote access, and other services for clients" },
] as const;

const FIELDS_WITHOUT_A_GROUP = ["name", "site", "role", "platform", "model", "connection", "include"];

export class Fields {
    static readonly SIDEBAR = GROUPS.map(({ group, title }) => ({ text: title, link: `/reference/fields/${group}` }));

    static pages(): { params: { group: string; title: string; description: string }; content: string }[] {
        const docs = Object.entries(FieldDocsReader.read(fileURLToPath(new URL("../../src/config/", import.meta.url)))).filter(
            ([path]) => !/\.secret(_file)?$/.test(path)
        );

        return GROUPS.map(({ group, title, holds }) => {
            const own = docs.filter(([path]) => (group === "device" ? FIELDS_WITHOUT_A_GROUP : [group]).includes(path.split(".")[0]!));

            return {
                params: { group, title, description: `This page shows each field for ${holds}.` },
                content: Fields.sections(group, own),
            };
        });
    }

    /** Makes one table for each setting that has fields, and one table for all other settings. */
    private static sections(group: string, docs: [path: string, doc: string][]): string {
        const depth = group === "device" ? 1 : 2;
        const sections = new Map<string, [path: string, doc: string][]>();
        for (const [path, doc] of docs) {
            const name = path.split(".").slice(0, depth).join(".");
            sections.set(name, [...(sections.get(name) ?? []), [path, doc]]);
        }

        const alone = [...sections.values()].filter((fields) => fields.length === 1).flat();
        const grouped = [...sections].filter(([, fields]) => fields.length > 1);

        return [
            ...(alone.length ? [Fields.table(alone)] : []),
            ...grouped.map(([name, fields]) => {
                const own = fields.find(([path]) => path === name)?.[1] ?? "";
                const inside = fields
                    .filter(([path]) => path !== name)
                    .map(([path, doc]): [string, string] => [path.slice(name.length + 1), doc]);
                return `## \`${name}\`\n\n${own}\n\n${Fields.table(inside)}`;
            }),
        ].join("\n\n");
    }

    private static table(fields: [path: string, doc: string][]): string {
        const known = new Set<string>();
        const rows = fields.filter(([path, doc]) => {
            const key = `${path.replaceAll(".*", "")} ${doc}`;
            return known.has(key) ? false : known.add(key);
        });

        return [
            "| Field | Description |",
            "| --- | --- |",
            ...rows.map(([path, doc]) => `| \`${path}\` | ${doc.replaceAll("|", "\\|")} |`),
        ].join("\n");
    }
}
