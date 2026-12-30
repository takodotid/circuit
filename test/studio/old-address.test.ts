import { describe, expect, test } from "bun:test";
import { OldAddress } from "../../src/studio/app/src/lib/old-address";

describe("an address after #", () => {
    test("becomes the path of the page", () => {
        expect(OldAddress.path("#devices")).toBe("/devices");
        expect(OldAddress.path("#devices/edge-01")).toBe("/devices/edge-01");
        expect(OldAddress.path("#devices/edge-01/ports")).toBe("/devices/edge-01/ports");
        expect(OldAddress.path("#secrets")).toBe("/secrets");
        expect(OldAddress.path("#tools/trace/192.0.2.5")).toBe("/tools/trace/192.0.2.5");
        expect(OldAddress.path("#compare/main")).toBe("/compare/main");
    });

    test("opens the graph, or one layer of the graph", () => {
        expect(OldAddress.path("#graph")).toBe("/");
        expect(OldAddress.path("#graph/l2")).toBe("/graph/l2");
        expect(OldAddress.path("#bgp")).toBe("/graph/bgp");
    });

    test("opens the page of a device", () => {
        expect(OldAddress.path("#device/edge-01")).toBe("/devices/edge-01");
    });

    test("keeps the data of a tool and of a search in the query", () => {
        expect(OldAddress.path("#tools/firewall/device=edge-01&chain=input&dst_port=22")).toBe(
            "/tools/firewall?device=edge-01&chain=input&dst_port=22"
        );
        expect(OldAddress.path("#tools/policy/device=edge-01&prefix=198.51.100.0%2F24")).toBe(
            "/tools/policy?device=edge-01&prefix=198.51.100.0%2F24"
        );
        expect(OldAddress.path("#tools/vlan")).toBe("/tools/vlan");
        expect(OldAddress.path("#search/edge%2001")).toBe("/search?q=edge+01");
    });

    test("opens the search page, also if the text of the search has an incorrect percent code", () => {
        expect(OldAddress.path("#search")).toBe("/search");
        expect(OldAddress.path("#search/100%")).toBe("/search?q=100%25");
    });

    test("gives no path if it is empty", () => {
        expect(OldAddress.path("")).toBeUndefined();
        expect(OldAddress.path("#")).toBeUndefined();
    });
});
