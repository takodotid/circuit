import { GraphLayer } from "./graph-layer";

export class OldAddress {
    static path(hash: string): string | undefined {
        const body = hash.replace(/^#\/?/, "");
        if (!body) return undefined;

        const [first = "", ...rest] = body.split("/");

        if (GraphLayer.isLayer(first)) return `/graph/${first}`;
        if (first === "graph") return rest[0] ? `/graph/${rest[0]}` : "/";
        if (first === "device") return `/devices/${rest.join("/")}`;

        if (first === "search") {
            const query = OldAddress.decodedOrSame(rest.join("/"));
            return query ? `/search?${new URLSearchParams({ q: query })}` : "/search";
        }

        const [tool, ...form] = rest;
        if (first === "tools" && (tool === "vlan" || tool === "firewall" || tool === "policy"))
            return form.length ? `/tools/${tool}?${form.join("/")}` : `/tools/${tool}`;

        return `/${body}`;
    }

    private static decodedOrSame(text: string): string {
        try {
            return decodeURIComponent(text);
        } catch {
            return text;
        }
    }
}
