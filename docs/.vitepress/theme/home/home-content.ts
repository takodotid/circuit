import circuit from "../../../../package.json";
import { MODELS } from "../../../../src/config/models";
import { LOGOS } from "../../../../src/platforms/logos";
import { Academy } from "../../academy";
import { data as exampleFiles } from "../examples.data";

export class HomeContent {
    static readonly REPOSITORY = circuit.repository.url.replace(/^git\+/, "").replace(/\.git$/, "");
    static readonly RELEASES = `${HomeContent.REPOSITORY}/releases`;
    static readonly EMAIL = circuit.author.email;

    static readonly STEPS: {
        title: string;
        text: string;
        command: string;
        output: { text: string; mark?: "added" | "removed" | "done" | "strong" }[];
    }[] = [
        {
            title: "Change the file.",
            text: "You write VLANs, ports, routing, and firewall rules with the same words for all vendors. Your editor checks each name while you type.",
            command: "git diff --unified=0 tor-b1.ts",
            output: [{ text: '+    "sfp-7": { description: "Sirius", access_vlan: "sirius" },', mark: "added" }],
        },
        {
            title: "Check the file.",
            text: "Circuit finds each setting that the device does not support. It also finds each change that does not obey your rules.",
            command: "circuit validate",
            output: [{ text: "✔ 5 device(s), no errors.", mark: "done" }],
        },
        {
            title: "Read the plan.",
            text: "Circuit reads the config of the device. Then it shows each command that it will send, in the language of the vendor.",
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
            title: "Send the commands.",
            text: "After your approval, Circuit sends the commands and then logs in again. If this login fails, Circuit does not keep the change.",
            command: "",
            output: [
                { text: "◆ Send these changes to tor-b1?", mark: "strong" },
                { text: "│ ● Yes / ○ No" },
                { text: "✔ Circuit applied the changes to tor-b1.", mark: "done" },
            ],
        },
    ];

    static readonly PATTERNS = [
        {
            name: "A single site",
            id: "single-site" as const,
            anchor: "a-single-site",
            text: "A home, an office, or an internal network. It has one router and one switch, without BGP.",
        },
        {
            name: "An edge router",
            id: "edge-router" as const,
            anchor: "an-edge-router",
            text: "An internet provider with an AS number, one IP transit, two internet exchanges, and home subscribers.",
        },
        {
            name: "Colocation with tenants",
            id: "colocation" as const,
            anchor: "colocation-with-tenants",
            text: "Each customer has different VLANs, addresses, and ports.",
        },
        {
            name: "An internet exchange",
            id: "internet-exchange" as const,
            anchor: "an-internet-exchange",
            text: "Two switches, one peering LAN, and one file for each member.",
        },
    ].map((pattern) => ({ ...pattern, files: exampleFiles[pattern.id]?.length ?? 0 }));

    static readonly PLATFORMS = [
        { name: "MikroTik RouterOS 7", platform: "routeros", logo: LOGOS.mikrotik },
        { name: "Huawei VRP", platform: "vrp", logo: LOGOS.huawei },
        { name: "Raisecom ROS", platform: "raisecom-ros", logo: LOGOS.raisecom },
        { name: "Juniper Junos", platform: "junos", logo: LOGOS.juniper },
        { name: "Fortinet FortiOS", platform: "fortios", logo: LOGOS.fortinet },
        { name: "Arista EOS", platform: "eos", logo: LOGOS.arista },
    ].map((entry) => ({ ...entry, models: Object.keys(MODELS[entry.platform as keyof typeof MODELS]) }));

    private static readonly MORE_LESSONS_ON_EACH_LEVEL = 2;

    static readonly LEVELS = Academy.LEVELS.map((level, index) => {
        const named = (index + 1) * HomeContent.MORE_LESSONS_ON_EACH_LEVEL;

        return {
            ...level,
            link: `/academy/#${level.slug}`,
            first: level.lessons.slice(0, named).map((lesson) => lesson.title),
            more: Math.max(0, level.lessons.length - named),
        };
    });

    static readonly FIRST_LESSON = `/academy/${Academy.LEVELS[0]!.slug}/${Academy.LEVELS[0]!.lessons[0]!.slug}`;

    static readonly USERS = [{ name: "Tako", logo: "/users/tako.png", link: "https://tako.id", width: 1292, height: 602 }];
}
