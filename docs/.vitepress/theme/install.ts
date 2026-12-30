export type System = "windows" | "unix" | "homebrew";

export class Install {
    static readonly UNIX = "curl -fsSL https://circuit.tako.id/install | sh";
    static readonly WINDOWS = "irm https://circuit.tako.id/install.ps1 | iex";
    static readonly HOMEBREW = "brew install takodotid/tap/circuit";

    static readonly SYSTEMS: readonly { id: System; name: string; shell: string; command: string }[] = [
        { id: "windows", name: "Windows", shell: "PowerShell", command: Install.WINDOWS },
        { id: "unix", name: "macOS and Linux", shell: "a terminal", command: Install.UNIX },
        { id: "homebrew", name: "Homebrew", shell: "a terminal", command: Install.HOMEBREW },
    ];

    static detect(): System {
        if (typeof navigator === "undefined") return "unix";

        const platform =
            (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.platform ?? "";

        return /^win/i.test(platform) || /windows/i.test(navigator.userAgent) ? "windows" : "unix";
    }
}
