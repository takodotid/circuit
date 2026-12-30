export type Mode = "epl" | "evpl";

export type Service = {
    id: "branch" | "dc";
    place: string;
    vlan: number;
    name: string;
    address: string;
};

export class Handoff {
    static readonly SERVICES: readonly Service[] = [
        { id: "branch", place: "the branch office", vlan: 2010, name: "to-branch", address: "10.255.0.1/30" },
        { id: "dc", place: "the data center", vlan: 2020, name: "to-dc", address: "10.255.0.5/30" },
    ];

    static readonly PORT = "25g-1";

    static code(mode: Mode, bought: readonly Service["id"][]): string {
        const { PORT, SERVICES } = Handoff;

        if (mode === "epl") {
            return [
                "interfaces: {",
                "    ethernet: {",
                `        "${PORT}": { description: "EPL to the branch office", addresses: ["${SERVICES[0]!.address}"] },`,
                "    },",
                "},",
            ].join("\n");
        }

        const services = SERVICES.filter((service) => bought.includes(service.id));

        if (services.length === 0) return "// No EVPL bought, so the port carries nothing.";

        const names = services.map((service) => `"${service.name}"`).join(", ");

        return [
            "switching: {",
            "    vlans: {",
            ...services.map((service) => `        "${service.name}": { id: ${service.vlan}, description: "EVPL to ${service.place}" },`),
            "    },",
            "},",
            "",
            "interfaces: {",
            "    ethernet: {",
            `        "${PORT}": { description: "Provider hand-off", trunk_vlans: [${names}] },`,
            "    },",
            "    vlan_interface: {",
            ...services.map((service) => `        "${service.name}": { vlan: "${service.name}", addresses: ["${service.address}"] },`),
            "    },",
            "},",
        ].join("\n");
    }
}
