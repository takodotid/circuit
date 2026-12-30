// Change these values to agree with your site.
export const home = literal({
    timezone: "Asia/Jakarta",
    addresses: {
        management: "192.168.10.0/24",
        router: "192.168.10.1/24",
        switch: "192.168.10.2/24",
    },
    vlans: {
        mgmt: { id: 10, description: "Management" },
        home: { id: 20, description: "Home" },
        guests: { id: 30, description: "Guests" },
    },
});
