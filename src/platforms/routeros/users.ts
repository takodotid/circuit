import { Secrets } from "../../core/secrets";
import type { Device } from "../../model";
import type { RouterOsRender } from "./render";
import { RouterOsSyntax } from "./syntax";

export class RouterOsUsers {
    private static readonly POLICIES = [
        "local",
        "telnet",
        "ssh",
        "ftp",
        "reboot",
        "read",
        "write",
        "policy",
        "test",
        "winbox",
        "password",
        "web",
        "sniff",
        "sensitive",
        "api",
        "romon",
        "rest-api",
    ] as const;

    private static readonly GROUPS = { admin: "full", operator: "circuit-operator", "read-only": "circuit-read-only" } as const;

    private static readonly BUILT_IN_GROUPS = ["full", "read", "write"];

    private static readonly GROUP_POLICIES: Record<
        "circuit-operator" | "circuit-read-only",
        readonly (typeof RouterOsUsers.POLICIES)[number][]
    > = {
        "circuit-read-only": ["local", "telnet", "ssh", "winbox", "web", "api", "rest-api", "read", "test"],
        "circuit-operator": ["local", "telnet", "ssh", "winbox", "web", "api", "rest-api", "read", "test", "write", "reboot"],
    };

    static render(render: RouterOsRender, device: Device): void {
        for (const group of RouterOsUsers.ownGroups(device))
            render.add("/user group", "add", { name: group, policy: RouterOsUsers.policy(group) });

        for (const [name, user] of RouterOsSyntax.entries(device.system?.users)) {
            render.add("/user", "add", {
                comment: user.description,
                group: RouterOsUsers.GROUPS[user.role],
                name,
                password: Secrets.marker(user.password),
            });
            for (const key of user.ssh_keys ?? []) render.add("/user ssh-keys", "add", { key, user: name });
        }

        RouterOsUsers.aaa(render, device);
    }

    static notExported(users: string, exported: string): string {
        const menus = (text: string) => text.split("\n").filter((line) => line.startsWith("/"));
        const printed = new Set(menus(exported).map((line) => line.trim()));
        let kept = true;

        return users
            .split("\n")
            .filter((line) => {
                if (line.startsWith("/")) kept = !printed.has(line.trim());
                return kept;
            })
            .join("\n");
    }

    private static aaa(render: RouterOsRender, device: Device): void {
        const aaa = device.system?.aaa;
        if (!aaa?.radius) return;

        render.radius(aaa.radius, "login");
        render.add("/user aaa", "set", {
            accounting: RouterOsSyntax.yesNo(aaa.accounting_events?.includes("login")),
            "default-group": RouterOsUsers.GROUPS[aaa.remote_role],
            "exclude-groups": [...RouterOsUsers.BUILT_IN_GROUPS, ...RouterOsUsers.ownGroups(device)].sort().join(","),
            "use-radius": "yes",
        });
    }

    private static ownGroups(device: Device): (keyof typeof RouterOsUsers.GROUP_POLICIES)[] {
        const aaa = device.system?.aaa;
        const roles = new Set(RouterOsSyntax.entries(device.system?.users).map(([, user]) => user.role));
        if (aaa?.radius) roles.add(aaa.remote_role);

        return [...roles].flatMap((role) => (role === "admin" ? [] : [RouterOsUsers.GROUPS[role]])).sort();
    }

    private static policy(group: keyof typeof RouterOsUsers.GROUP_POLICIES): string {
        const allows = (policy: (typeof RouterOsUsers.POLICIES)[number]) => RouterOsUsers.GROUP_POLICIES[group].includes(policy);
        const denied = RouterOsUsers.POLICIES.filter((policy) => !allows(policy)).map((policy) => `!${policy}`);
        return [...RouterOsUsers.POLICIES.filter(allows), ...denied].join(",");
    }
}
