export class PortRow {
    static readonly FLASH_TIME = 1600;

    static id(port: string): string {
        return `port-${port}`;
    }

    static show(port: string): void {
        const row = document.getElementById(PortRow.id(port));
        row?.scrollIntoView({ block: "center", behavior: "smooth" });
        row?.classList.add("flash");
        setTimeout(() => row?.classList.remove("flash"), PortRow.FLASH_TIME);
    }
}
