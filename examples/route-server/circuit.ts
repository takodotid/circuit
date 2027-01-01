import { frr } from "./adapters/frr";

export const as64500 = circuit({
    asn: 64500,
    sites: {
        "ix-1": { description: "The site of the exchange. The route server is a Linux server with FRRouting." },
    },
    adapters: [frr],
    checks: {
        imports_end_in_accept_or_reject: true,
    },
});
