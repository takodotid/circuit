import { describe, expect, test } from "bun:test";
import { FieldDocs } from "../../src/studio/app/src/lib/field-docs";
import { FieldDocsReader } from "../../src/studio/field-docs";

describe("field docs", () => {
    const read = FieldDocsReader.read();
    const packed = FieldDocsReader.pack(read);

    test("each field of a device has its documentation", () => {
        expect(read["name"]).toStartWith("The hostname of the device.");
        expect(read["routing.bgp.neighbors.*.remote_as"]).toStartWith("The neighbor's AS.");
        expect(read["firewall.filter.input.default_action"]).toBe("The action for a packet that no rule matches. The default is `accept`.");
        expect(read["routing.policies.*.*.then"]).toContain("accepted or rejected");
    });

    test("a path with real names and item numbers finds the field, but a path to an item finds none", () => {
        expect(FieldDocs.find("switching.vlans.servers.id", packed)).toBe(read["switching.vlans.*.id"]);
        expect(FieldDocs.find("routing.policies.transit-import.0.then", packed)).toBe(read["routing.policies.*.*.then"]);
        expect(FieldDocs.find("interfaces.ethernet.*.link.through", packed)).toBe(read["interfaces.ethernet.*.link.through"]);
        expect(FieldDocs.find("routing.nothing", packed)).toBeUndefined();
        expect(FieldDocs.find("routing.policies.transit-import", packed)).toBeUndefined();
    });

    test("the title of a column has the documentation that the page contains", () => {
        const page = globalThis as { __FIELD_DOCS__?: typeof packed };
        expect(FieldDocs.column("ID", "switching.vlans.*.id")).toEqual({ label: "ID" });

        page.__FIELD_DOCS__ = packed;
        try {
            expect(FieldDocs.column("ID", "switching.vlans.*.id")).toEqual({ label: "ID", doc: read["switching.vlans.*.id"]! });
            expect(FieldDocs.column("Ports", "switching.nothing")).toEqual({ label: "Ports" });
        } finally {
            delete page.__FIELD_DOCS__;
        }
    });

    test("the page contains each text one time, and it does not contain the fields of a secret", () => {
        expect(new Set(packed.docs).size).toBe(packed.docs.length);
        expect(FieldDocs.find("system.users.operator.password.secret", packed)).toBeUndefined();
        expect(JSON.stringify(packed).length).toBeLessThan(JSON.stringify(read).length / 1.5);
    });
});
