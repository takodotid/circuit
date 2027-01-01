import type { Device } from "../model";

/** Finds the fields of a device that a function does not read. */
export class DeviceReads {
    private static readonly NOT_IN_THE_CONFIG: readonly RegExp[] = [
        /^(name|site|role|platform|model)$/,
        /^connection\./,
        /^interfaces\.\w+\.[^.]+\.(link|exchange)\./,
        /^switching\.vlans\.[^.]+\.untrusted$/,
    ];

    readonly device: Device;

    private readonly leaves = new Set<string>();
    private readonly found = new Set<string>();
    private readonly proxies = new Map<object, object>();

    constructor(device: Device) {
        const copy = structuredClone(device);
        this.collect(copy, "");
        this.device = this.watched(copy, "") as Device;
    }

    unread(): string[] {
        const login = `system.users.${this.device.connection.user}.`;
        return [...this.leaves].filter(
            (path) =>
                !this.found.has(path) && !path.startsWith(login) && !DeviceReads.NOT_IN_THE_CONFIG.some((pattern) => pattern.test(path))
        );
    }

    private static isLeaf(value: unknown): boolean {
        if (!value || typeof value !== "object") return true;
        return "secret" in value || "secret_file" in value || !Object.keys(value).length;
    }

    private static step(holder: object, path: string, key: string): string {
        if (Array.isArray(holder)) return `${path}[${key}]`;
        return path ? `${path}.${key}` : key;
    }

    private collect(value: object, path: string): void {
        for (const [key, inner] of Object.entries(value)) {
            const at = DeviceReads.step(value, path, key);
            if (DeviceReads.isLeaf(inner)) this.leaves.add(at);
            else this.collect(inner as object, at);
        }
    }

    private watched(value: object, path: string): object {
        const known = this.proxies.get(value);
        if (known) return known;

        const proxy = new Proxy(value, {
            get: (target, key, receiver) => {
                const inner: unknown = Reflect.get(target, key, receiver);
                if (typeof key === "symbol" || !Object.hasOwn(target, key)) return inner;

                const at = DeviceReads.step(target, path, key);
                if (DeviceReads.isLeaf(inner)) this.found.add(at);
                return inner && typeof inner === "object" ? this.watched(inner, at) : inner;
            },
        });
        this.proxies.set(value, proxy);
        return proxy;
    }
}
