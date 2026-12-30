import { afterEach, expect, spyOn, test } from "bun:test";

type PageExport = { csv: (head: string[], rows: string[][]) => string; save: (name: string, blob: Blob) => void };

const exportFile = "../../src/studio/app/src/lib/export";
const { Export } = (await import(exportFile)) as { Export: PageExport };
const page = globalThis as { document?: unknown };

afterEach(() => {
    delete page.document;
});

test("a CSV cell with a comma, a quotation mark, or a new line is in quotation marks", () => {
    const rows = [
        ["edge-01", 'port "1", trunk'],
        ["tor-01", "line 1\nline 2"],
    ];
    expect(Export.csv(["Device", "Note"], rows)).toBe('Device,Note\nedge-01,"port ""1"", trunk"\ntor-01,"line 1\nline 2"\n');
});

test("the browser saves a file with its name, and the page then releases the memory of the file", async () => {
    const saved: { name: string; text: Promise<string> }[] = [];
    const blobs = new Map<string, Blob>();
    const create = spyOn(URL, "createObjectURL").mockImplementation((blob) => {
        blobs.set("blob:1", blob as Blob);
        return "blob:1";
    });
    const release = spyOn(URL, "revokeObjectURL").mockImplementation((address) => void blobs.delete(address));
    const timer = spyOn(globalThis, "setTimeout").mockImplementation((() => 0) as unknown as typeof setTimeout);
    page.document = {
        createElement: () => {
            const link = { href: "", download: "", click: () => saved.push({ name: link.download, text: blobs.get(link.href)!.text() }) };
            return link;
        },
    };

    try {
        Export.save("ports.csv", new Blob(["Device,Port\n"]));
        expect(saved.map(({ name }) => name)).toEqual(["ports.csv"]);
        expect(await saved[0]!.text).toBe("Device,Port\n");
        expect(blobs.size).toBe(1);
        (timer.mock.calls.at(-1)![0] as () => void)();
        expect(blobs.size).toBe(0);
    } finally {
        for (const spy of [create, release, timer]) spy.mockRestore();
    }
});
