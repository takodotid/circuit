export class Export {
    private static readonly URL_LIFETIME_MS = 1000;

    static csv(head: readonly string[], rows: readonly (readonly string[])[]): string {
        const cell = (text: string) => (/[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);
        return `${[head, ...rows].map((row) => row.map(cell).join(",")).join("\n")}\n`;
    }

    static save(name: string, blob: Blob): void {
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), Export.URL_LIFETIME_MS);
    }
}
