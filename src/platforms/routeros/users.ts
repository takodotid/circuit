// Users, the groups of their roles, and logins through RADIUS: rendered, and read from `/user export`.

import { Secrets } from "../../core/secrets";
import type { Device } from "../../model";
import type { RouterOsRender } from "./render";
import { RouterOsSyntax } from "./syntax";

export class RouterOsUsers {
    /** RouterOS's login policies, in the order it prints them (TRAPS.md). */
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

    /** Each role's group. `full` is RouterOS's own. Circuit writes the others, since RouterOS's `read` and `write` also reboot, see secrets, capture traffic, and change their own password (TRAPS.md). */
    private static readonly GROUPS = { admin: "full", operator: "circuit-operator", "read-only": "circuit-read-only" } as const;

    /** RouterOS's own groups, which can't be removed (TRAPS.md). */
    private static readonly BUILT_IN_GROUPS = ["full", "read", "write"];

    /**
     * The policies each group Circuit writes allows. Read-only logs in by every way, reads the configuration and the state, and runs ping and traceroute (`test`). An operator also changes the configuration (`write`) and reboots. Which services answer is `management`'s. Neither sees secrets (`sensitive`), captures traffic (`sniff`), changes its own password, manages users (`policy`), reaches files (`ftp`), or uses RoMON.
     */
    private static readonly GROUP_POLICIES: Record<
        "circuit-operator" | "circuit-read-only",
        readonly (typeof RouterOsUsers.POLICIES)[number][]
    > = {
        "circuit-read-only": ["local", "telnet", "ssh", "winbox", "web", "api", "rest-api", "read", "test"],
        "circuit-operator": ["local", "telnet", "ssh", "winbox", "web", "api", "rest-api", "read", "test", "write", "reboot"],
    };

    /** The groups Circuit writes for the roles of `users` and of `aaa`, each user, and RADIUS logins. */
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

    /** The menus of `/user export` that the export doesn't print too, such as `/user group` (TRAPS.md), each with its lines. A wrapped line goes on indented, so only a menu starts with `/`. */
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

    /** RADIUS logins. Every group a server may name is excluded, so each user a server accepts gets the default group, `remote_role`. `unsupported()` refuses TACACS+. */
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

    /** The groups Circuit writes: one for each role other than `admin` that a user or `aaa.remote_role` takes. */
    private static ownGroups(device: Device): (keyof typeof RouterOsUsers.GROUP_POLICIES)[] {
        const aaa = device.system?.aaa;
        const roles = new Set(RouterOsSyntax.entries(device.system?.users).map(([, user]) => user.role));
        if (aaa?.radius) roles.add(aaa.remote_role);

        return [...roles].flatMap((role) => (role === "admin" ? [] : [RouterOsUsers.GROUPS[role]])).sort();
    }

    /** A group's policies as RouterOS prints them: the ones it allows, then the others denied with `!`. A `set` changes only the policies it lists, so it lists each (TRAPS.md). */
    private static policy(group: keyof typeof RouterOsUsers.GROUP_POLICIES): string {
        const allows = (policy: (typeof RouterOsUsers.POLICIES)[number]) => RouterOsUsers.GROUP_POLICIES[group].includes(policy);
        const denied = RouterOsUsers.POLICIES.filter((policy) => !allows(policy)).map((policy) => `!${policy}`);
        return [...RouterOsUsers.POLICIES.filter(allows), ...denied].join(",");
    }
}
