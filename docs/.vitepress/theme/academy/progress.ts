import { ref } from "vue";
import { Academy } from "../../academy.ts";

export class Progress {
    private static readonly KEY = "circuit-academy-done";

    static readonly CHECKS_KEY = "circuit-academy-checks";

    static readonly done = ref<Record<string, number>>({});

    static readonly passed = ref<Record<string, number>>({});

    static readonly GATED = Academy.LEVELS.slice(1).map((level) => level.slug);

    /** The browser runs this script before it shows the page. */
    static readonly LOCK_SCRIPT = `(function () {
    try {
        var gated = ${JSON.stringify(Progress.GATED)};
        var match = location.pathname.match(new RegExp("^/academy/([a-z-]+)/"));
        var needed = match ? gated.indexOf(match[1]) : -1;
        if (needed < 0) return;
        var checks = JSON.parse(localStorage.getItem("${Progress.CHECKS_KEY}") || "{}");
        if (!gated.slice(needed).some(function (level) { return checks[level]; })) document.documentElement.classList.add("academy-locked");
    } catch (error) {}
})();`;

    private static loaded = false;

    static isOpen(slug: string, checks: Record<string, number> = Progress.passed.value) {
        const needed = Progress.GATED.indexOf(slug);
        return needed === -1 || Progress.GATED.slice(needed).some((level) => Boolean(checks[level]));
    }

    static load() {
        if (Progress.loaded || typeof window === "undefined") return;
        Progress.loaded = true;

        Progress.done.value = Progress.read(Progress.KEY);
        Progress.passed.value = Progress.read(Progress.CHECKS_KEY);

        window.addEventListener("storage", (event) => {
            if (event.key === Progress.KEY) Progress.done.value = Progress.read(Progress.KEY);
            if (event.key === Progress.CHECKS_KEY) Progress.passed.value = Progress.read(Progress.CHECKS_KEY);
        });
    }

    private static read(key: string): Record<string, number> {
        try {
            const saved = JSON.parse(localStorage.getItem(key) ?? "{}");
            return saved && typeof saved === "object" ? saved : {};
        } catch {
            return {};
        }
    }

    private static write(key: string, value: Record<string, number>) {
        try {
            localStorage.setItem(key, JSON.stringify(value));
        } catch {}
    }

    private static save() {
        Progress.write(Progress.KEY, Progress.done.value);
    }

    static setPassed(slug: string) {
        Progress.passed.value = { ...Progress.passed.value, [slug]: Date.now() };
        Progress.write(Progress.CHECKS_KEY, Progress.passed.value);
    }

    static normalize(path: string) {
        return path.replace(/\.html$/, "").replace(/\/index$/, "/");
    }

    static isDone(link: string) {
        return Boolean(Progress.done.value[Progress.normalize(link)]);
    }

    static setDone(link: string, finished: boolean) {
        const next = { ...Progress.done.value };

        if (finished) next[Progress.normalize(link)] = Date.now();
        else delete next[Progress.normalize(link)];

        Progress.done.value = next;
        Progress.save();
    }

    static reset() {
        Progress.done.value = {};
        Progress.passed.value = {};
        Progress.save();
        Progress.write(Progress.CHECKS_KEY, Progress.passed.value);
    }
}
