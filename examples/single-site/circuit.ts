import { managementStaysOnTrunks } from "./lib/checks";

export const as64500 = circuit({
    asn: 64500,
    sites: {
        home: { description: "A home or a small office. It has one router and one switch." },
    },
    // #region checks
    checks: {
        same_vlan_ids: true,
        management_stays_on_trunks: managementStaysOnTrunks,
    },
    // #endregion checks
});
