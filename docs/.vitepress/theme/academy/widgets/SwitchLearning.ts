import { onBeforeUnmount, onMounted, ref } from "vue";

export type Host = {
    id: string;
    kind: "laptop" | "desktop" | "printer" | "camera" | "server";
    label: string;
    mac: string;
    port: number;
};

export class Lan {
    static readonly BROADCAST = "ff:ff:ff:ff:ff:ff";

    static readonly HOSTS: Host[] = [
        { id: "laptop", kind: "laptop", label: "Laptop", mac: "3a:91:5c:0e:72:1a", port: 1 },
        { id: "desktop", kind: "desktop", label: "Desktop", mac: "6e:04:b8:9d:23:2b", port: 2 },
        { id: "printer", kind: "printer", label: "Printer", mac: "02:7c:e1:46:a8:3c", port: 3 },
        { id: "camera", kind: "camera", label: "Camera", mac: "aa:18:f3:6b:05:4d", port: 4 },
        { id: "server", kind: "server", label: "Server", mac: "0e:c2:7d:31:9e:5e", port: 5 },
    ];

    static host(id: string) {
        return Lan.HOSTS.find((host) => host.id === id)!;
    }
}

export function useNarrow(width = 640) {
    const narrow = ref(false);
    let query: MediaQueryList | undefined;

    const update = () => {
        narrow.value = query?.matches ?? false;
    };

    onMounted(() => {
        query = matchMedia(`(max-width: ${width}px)`);
        update();
        query.addEventListener("change", update);
    });

    onBeforeUnmount(() => query?.removeEventListener("change", update));

    return narrow;
}

export function usePause() {
    const timers = new Set<ReturnType<typeof setTimeout>>();

    onBeforeUnmount(() => {
        for (const timer of timers) clearTimeout(timer);
        timers.clear();
    });

    return (milliseconds: number) =>
        new Promise<void>((resolve) => {
            const timer = setTimeout(() => {
                timers.delete(timer);
                resolve();
            }, milliseconds);
            timers.add(timer);
        });
}

export class Motion {
    static still() {
        return matchMedia("(prefers-reduced-motion: reduce)").matches;
    }
}
