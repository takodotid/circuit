// The router file the PlanEditor widget edits, and the plan Circuit made for each set of edits.
// Each plan is what Circuit's RouterOS adapter planned for that file, against the router running the file without edits.

export type Edits = {
    /** Give port 25g-1 a description. */
    describe: boolean;
    /** Take the intern's login out of the file. */
    removeIntern: boolean;
    /** Give the router a DNS server to ask. */
    dns: boolean;
    /** Someone turned on port 25g-5 by hand, so the router runs something the file does not hold. */
    drift: boolean;
};

export class RouterFile {
    /** The router's file with these edits, line by line, each line marked when an edit wrote it. */
    static of(edits: Edits): { text: string; changed: number[] } {
        const lines: { text: string; changed?: boolean }[] = [
            { text: 'import { as64500 } from "../../circuit";' },
            { text: "" },
            { text: "export default as64500.device({" },
            { text: '    name: "router",' },
            { text: '    site: "office",' },
            { text: '    platform: "routeros",' },
            { text: '    model: "CCR2216-1G-12XS-2XQ",' },
            { text: '    connection: { host: "192.168.10.1", user: "operator" },' },
            { text: "    system: {" },
        ];

        if (edits.dns) lines.push({ text: '        dns: { servers: ["203.0.113.53"] },', changed: true });

        lines.push({ text: "        users: {" }, { text: '            operator: { role: "admin", password: secret("ROUTER_PASSWORD") },' });

        if (!edits.removeIntern) lines.push({ text: '            intern: { role: "read-only", password: secret("INTERN_PASSWORD") },' });

        lines.push(
            { text: "        }," },
            { text: "    }," },
            { text: '    management: { allow: ["192.168.10.0/24"], ssh: {} },' },
            { text: "" },
            { text: "    interfaces: {" },
            { text: "        ethernet: {" },
            { text: '            "1g-1": { description: "Internet provider", addresses: ["203.0.113.2/30"] },' }
        );

        lines.push(
            edits.describe
                ? { text: '            "25g-1": { description: "Office", addresses: ["192.168.10.1/24"] },', changed: true }
                : { text: '            "25g-1": { addresses: ["192.168.10.1/24"] },' }
        );

        lines.push(
            { text: "        }," },
            { text: "    }," },
            { text: '    routing: { static_routes: [{ prefix: "0.0.0.0/0", next_hop: "203.0.113.1" }] },' },
            { text: "});" }
        );

        return {
            text: lines.map((line) => line.text).join("\n"),
            changed: lines.flatMap((line, index) => (line.changed ? [index + 1] : [])),
        };
    }

    /** The key of a set of edits in `PLANS`. */
    static key(edits: Edits) {
        return [edits.describe, edits.removeIntern, edits.dns, edits.drift].map((on) => (on ? "1" : "0")).join("");
    }

    /** What `circuit diff router` printed for each set of edits. */
    static readonly PLANS: Record<string, string> = {
        "0000": "✔ router already matches its config.\n",
        "0001": "router: 1 command(s) in 1 step(s)\n  /interface ethernet\n    ~ set [ find default-name=sfp28-5 ] disabled=yes\n",
        "0010": "router: 1 command(s) in 1 step(s)\n  /ip dns\n    ~ set servers=203.0.113.53\n",
        "0011": "router: 2 command(s) in 2 step(s)\n  /interface ethernet\n    ~ set [ find default-name=sfp28-5 ] disabled=yes\n  /ip dns\n    ~ set servers=203.0.113.53\n",
        "0100": "router: 2 command(s) in 2 step(s)\n  /user\n    - add group=circuit-read-only name=intern\n  /user group\n    - add name=circuit-read-only policy=local,telnet,ssh,read,test,winbox,web,api,rest-api,!ftp,!reboot,!write,!policy,!password,!sniff,!sensitive,!romon\n",
        "0101": "router: 3 command(s) in 3 step(s)\n  /interface ethernet\n    ~ set [ find default-name=sfp28-5 ] disabled=yes\n  /user\n    - add group=circuit-read-only name=intern\n  /user group\n    - add name=circuit-read-only policy=local,telnet,ssh,read,test,winbox,web,api,rest-api,!ftp,!reboot,!write,!policy,!password,!sniff,!sensitive,!romon\n",
        "0110": "router: 3 command(s) in 3 step(s)\n  /ip dns\n    ~ set servers=203.0.113.53\n  /user\n    - add group=circuit-read-only name=intern\n  /user group\n    - add name=circuit-read-only policy=local,telnet,ssh,read,test,winbox,web,api,rest-api,!ftp,!reboot,!write,!policy,!password,!sniff,!sensitive,!romon\n",
        "0111": "router: 4 command(s) in 4 step(s)\n  /interface ethernet\n    ~ set [ find default-name=sfp28-5 ] disabled=yes\n  /ip dns\n    ~ set servers=203.0.113.53\n  /user\n    - add group=circuit-read-only name=intern\n  /user group\n    - add name=circuit-read-only policy=local,telnet,ssh,read,test,winbox,web,api,rest-api,!ftp,!reboot,!write,!policy,!password,!sniff,!sensitive,!romon\n",
        "1000": 'router: 2 command(s) in 2 step(s)\n  /interface ethernet\n    ~ set [ find default-name=sfp28-1 ] comment=Office\n  /ip address\n    ~ {"address":"192.168.10.1/24"} comment=Office\n',
        "1001": 'router: 3 command(s) in 2 step(s)\n  /interface ethernet\n    ~ set [ find default-name=sfp28-1 ] comment=Office\n    ~ set [ find default-name=sfp28-5 ] disabled=yes\n  /ip address\n    ~ {"address":"192.168.10.1/24"} comment=Office\n',
        "1010": 'router: 3 command(s) in 3 step(s)\n  /interface ethernet\n    ~ set [ find default-name=sfp28-1 ] comment=Office\n  /ip address\n    ~ {"address":"192.168.10.1/24"} comment=Office\n  /ip dns\n    ~ set servers=203.0.113.53\n',
        "1011": 'router: 4 command(s) in 3 step(s)\n  /interface ethernet\n    ~ set [ find default-name=sfp28-1 ] comment=Office\n    ~ set [ find default-name=sfp28-5 ] disabled=yes\n  /ip address\n    ~ {"address":"192.168.10.1/24"} comment=Office\n  /ip dns\n    ~ set servers=203.0.113.53\n',
        "1100": 'router: 4 command(s) in 4 step(s)\n  /interface ethernet\n    ~ set [ find default-name=sfp28-1 ] comment=Office\n  /ip address\n    ~ {"address":"192.168.10.1/24"} comment=Office\n  /user\n    - add group=circuit-read-only name=intern\n  /user group\n    - add name=circuit-read-only policy=local,telnet,ssh,read,test,winbox,web,api,rest-api,!ftp,!reboot,!write,!policy,!password,!sniff,!sensitive,!romon\n',
        "1101": 'router: 5 command(s) in 4 step(s)\n  /interface ethernet\n    ~ set [ find default-name=sfp28-1 ] comment=Office\n    ~ set [ find default-name=sfp28-5 ] disabled=yes\n  /ip address\n    ~ {"address":"192.168.10.1/24"} comment=Office\n  /user\n    - add group=circuit-read-only name=intern\n  /user group\n    - add name=circuit-read-only policy=local,telnet,ssh,read,test,winbox,web,api,rest-api,!ftp,!reboot,!write,!policy,!password,!sniff,!sensitive,!romon\n',
        "1110": 'router: 5 command(s) in 5 step(s)\n  /interface ethernet\n    ~ set [ find default-name=sfp28-1 ] comment=Office\n  /ip address\n    ~ {"address":"192.168.10.1/24"} comment=Office\n  /ip dns\n    ~ set servers=203.0.113.53\n  /user\n    - add group=circuit-read-only name=intern\n  /user group\n    - add name=circuit-read-only policy=local,telnet,ssh,read,test,winbox,web,api,rest-api,!ftp,!reboot,!write,!policy,!password,!sniff,!sensitive,!romon\n',
        "1111": 'router: 6 command(s) in 5 step(s)\n  /interface ethernet\n    ~ set [ find default-name=sfp28-1 ] comment=Office\n    ~ set [ find default-name=sfp28-5 ] disabled=yes\n  /ip address\n    ~ {"address":"192.168.10.1/24"} comment=Office\n  /ip dns\n    ~ set servers=203.0.113.53\n  /user\n    - add group=circuit-read-only name=intern\n  /user group\n    - add name=circuit-read-only policy=local,telnet,ssh,read,test,winbox,web,api,rest-api,!ftp,!reboot,!write,!policy,!password,!sniff,!sensitive,!romon\n',
    };
}
