import circuit from "../../../../package.json";
import { MODELS } from "../../../../src/config/models";
import { Academy } from "../../academy";
import { data as exampleFiles } from "../examples.data";

export class HomeContent {
    static readonly REPOSITORY = circuit.repository.url.replace(/^git\+/, "").replace(/\.git$/, "");
    static readonly RELEASES = `${HomeContent.REPOSITORY}/releases`;
    static readonly EMAIL = circuit.author.email;

    /** One change, from the file to the device, as a terminal shows it: each step with what is typed and what Circuit answers. */
    static readonly STEPS: {
        title: string;
        text: string;
        command: string;
        output: { text: string; mark?: "added" | "removed" | "done" | "strong" }[];
    }[] = [
        {
            title: "Change the file.",
            text: "VLANs, ports, addresses, routing, firewall: the same words for every vendor. Your editor checks every name as you type.",
            command: "git diff --unified=0 tor-b1.ts",
            output: [{ text: '+    "10g-7": { description: "Sirius", access_vlan: "sirius" },', mark: "added" }],
        },
        {
            title: "Check it.",
            text: "Circuit catches what a device cannot do, and any rule of your own that the change breaks.",
            command: "circuit validate",
            output: [{ text: "✔ 5 device(s), no errors.", mark: "done" }],
        },
        {
            title: "Read the plan.",
            text: "Circuit reads what the device runs now, and shows every command that would be sent, in the vendor's own language.",
            command: "circuit apply tor-b1",
            output: [
                { text: "tor-b1: 5 command(s) in 1 step(s)", mark: "strong" },
                { text: "  interface 10GE1/0/7", mark: "strong" },
                { text: "    - shutdown", mark: "removed" },
                { text: "    + description Sirius", mark: "added" },
                { text: "    + port default vlan 1012", mark: "added" },
            ],
        },
        {
            title: "Say yes.",
            text: "Circuit applies the change the safest way the device allows, and keeps it only once it can still log in afterwards.",
            command: "",
            output: [
                { text: "◆ Send these changes to tor-b1?", mark: "strong" },
                { text: "│ ● Yes / ○ No" },
                { text: "✔ tor-b1 applied.", mark: "done" },
            ],
        },
    ];

    static readonly PATTERNS = [
        {
            name: "A single site",
            id: "single-site" as const,
            anchor: "a-single-site",
            text: "A home, an office, or an internal network. A router and a switch, no BGP.",
        },
        {
            name: "An edge router",
            id: "edge-router" as const,
            anchor: "an-edge-router",
            text: "Your own AS number, with an IP transit and an internet exchange.",
        },
        {
            name: "Colocation with tenants",
            id: "colocation" as const,
            anchor: "colocation-with-tenants",
            text: "Customers who each get their own VLANs, addresses, and ports.",
        },
        {
            name: "An internet exchange",
            id: "internet-exchange" as const,
            anchor: "an-internet-exchange",
            text: "Two fabric switches, one peering LAN, and a file per member.",
        },
    ].map((pattern) => ({ ...pattern, files: exampleFiles[pattern.id]?.length ?? 0 }));

    // Each vendor's logo is its own wordmark, drawn in the page's ink like the users' logos. Its size is the logo's viewBox.
    static readonly PLATFORMS = [
        { name: "MikroTik RouterOS 7", platform: "routeros", logo: "/vendors/mikrotik.svg", width: 258.95, height: 44.62 },
        { name: "Huawei VRP", platform: "vrp", logo: "/vendors/huawei.svg", width: 57.582, height: 9.842 },
        { name: "Raisecom ROS", platform: "raisecom-ros", logo: "/vendors/raisecom.svg", width: 391, height: 64 },
        { name: "Juniper Junos", platform: "junos", logo: "/vendors/juniper.svg", width: 718.2, height: 196.3 },
        { name: "Fortinet FortiOS", platform: "fortios", logo: "/vendors/fortinet.svg", width: 487.6, height: 55 },
        { name: "Arista EOS", platform: "eos", logo: "/vendors/arista.svg", width: 1115, height: 175 },
    ].map((entry) => ({ ...entry, models: Object.keys(MODELS[entry.platform as keyof typeof MODELS]) }));

    /** How many lessons the first level lists on the home page. Each level after it lists as many more, so the levels rise like stairs. */
    private static readonly LESSONS_A_STEP = 2;

    static readonly LEVELS = Academy.LEVELS.map((level, index) => {
        const named = (index + 1) * HomeContent.LESSONS_A_STEP;

        return {
            ...level,
            link: `/academy/#${level.slug}`,
            first: level.lessons.slice(0, named).map((lesson) => lesson.title),
            more: Math.max(0, level.lessons.length - named),
        };
    });

    static readonly FIRST_LESSON = `/academy/${Academy.LEVELS[0]!.slug}/${Academy.LEVELS[0]!.lessons[0]!.slug}`;

    // Networks that run on Circuit in production. Each logo uses the page's ink, so one image works in light and dark.
    static readonly USERS = [{ name: "Tako", logo: "/users/tako.png", link: "https://tako.id", width: 1292, height: 602 }];
}
