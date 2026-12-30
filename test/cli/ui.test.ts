import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { Ui } from "../../src/cli/ui";

const tty = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
const columns = Object.getOwnPropertyDescriptor(process.stdout, "columns");

afterEach(() => {
    if (tty) Object.defineProperty(process.stdout, "isTTY", tty);
    else delete (process.stdout as { isTTY?: boolean }).isTTY;
    if (columns) Object.defineProperty(process.stdout, "columns", columns);
    else delete (process.stdout as { columns?: number }).columns;
});

const noColor = process.env.NO_COLOR;

afterEach(() => {
    if (noColor === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = noColor;
});

const plain = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "");

describe("the table", () => {
    test("aligns the columns, with the numbers on the right", () => {
        const table = plain(
            Ui.table(
                [{ title: "Neighbor" }, { title: "Prefixes", right: true }],
                [
                    ["hurricane-electric", "987654"],
                    ["de-cix", "0"],
                ]
            )
        );

        expect(table).toBe(
            [
                "┌────────────────────┬──────────┐",
                "│ Neighbor           │ Prefixes │",
                "├────────────────────┼──────────┤",
                "│ hurricane-electric │   987654 │",
                "│ de-cix             │        0 │",
                "└────────────────────┴──────────┘",
            ].join("\n")
        );
    });

    test("puts the last column on more than one line if the terminal is too small", () => {
        Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
        Object.defineProperty(process.stdout, "columns", { value: 40, configurable: true });

        const lines = plain(
            Ui.table([{ title: "Neighbor" }, { title: "Cause" }], [["de-cix", "limit exceeded: more than 100000 prefixes"]])
        ).split("\n");

        for (const line of lines) expect(line.length).toBeLessThanOrEqual(40);
        expect(lines.filter((line) => line.startsWith("│")).length).toBeGreaterThan(2);
    });
});

test("with `NO_COLOR`, a terminal gets no colors", () => {
    Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });

    delete process.env.NO_COLOR;
    expect(Ui.bold("core-01")).not.toBe("core-01");
    process.env.NO_COLOR = "1";
    expect(Ui.bold("core-01")).toBe("core-01");
});

/** Runs the work as in a terminal of the given width, and gives all text that the terminal gets. */
async function terminal(work: () => unknown, width = 80): Promise<{ shown: string; exitCode?: number }> {
    let shown = "";
    let exitCode: number | undefined;
    const add = (text: unknown) => ((shown += String(text)), true);
    const { interactive } = Ui;

    process.env.NO_COLOR = "1";
    Object.defineProperty(process.stdout, "columns", { value: width, configurable: true });
    Object.assign(Ui, { interactive: true });
    spyOn(process.stdout, "write").mockImplementation(add);
    for (const name of ["log", "error", "warn", "info"] as const) spyOn(console, name).mockImplementation((text) => void add(`${text}\n`));
    spyOn(process, "exit").mockImplementation((code) => {
        exitCode = Number(code);
        throw new Error("exit");
    });

    try {
        await work();
    } catch (error) {
        if (exitCode === undefined) throw error;
    } finally {
        mock.restore();
        Object.assign(Ui, { interactive });
    }
    return { shown: plain(shown), ...(exitCode === undefined ? {} : { exitCode }) };
}

const shows = async (text: string, seen: () => string) => {
    while (!seen().includes(text)) await Bun.sleep(1);
};
const press = (name: string, character = "", ctrl = false) =>
    process.stdin.emit("keypress", character, { name, ctrl, sequence: character });
const type = (text: string) => {
    for (const character of text) process.stdin.emit("data", Buffer.from(character));
};

describe("a prompt", () => {
    test("gives the answer that you type or select", async () => {
        const { shown } = await terminal(async () => {
            const agreed = Ui.confirm("Send the changes?");
            press("y", "y");
            expect(await agreed).toBe(true);

            const selected = Ui.select("Select a device.", [
                { value: 1, label: "edge-01" },
                { value: 2, label: "edge-02" },
            ]);
            press("down");
            press("return");
            expect(await selected).toBe(2);

            const typed = Ui.text("Type a name.", { placeholder: "edge-01", check: (name) => (name === "ab" ? undefined : "Too short.") });
            type("a\rb\r");
            expect(await typed).toBe("ab");

            const secret = Ui.secret("Type the password.");
            type("\rxy\r");
            expect(await secret).toBe("xy");

            const empty = Ui.secret("Type a password, or press Enter.", { empty: true });
            type("\r");
            expect(await empty).toBe("");
        });
        expect(shown).toContain("Send the changes?");
        expect(shown).toContain("Too short.");
        expect(shown).toContain("Type a value.");
        expect(shown).not.toContain("xy");
    });

    test("stops the command with the exit code 130 if you press Ctrl+C", async () => {
        const { shown, exitCode } = await terminal(async () => {
            const answer = Ui.confirm("Send the changes?");
            press("c", "\x03", true);
            await answer;
        });
        expect(shown).toContain("Circuit stopped, and made no changes.");
        expect(exitCode).toBe(130);
    });
});

describe("a step", () => {
    test("shows its message in the width of the terminal, and then the result", async () => {
        const { shown } = await terminal(async () => {
            expect(await Ui.step("Read the config of a device with a long name", async () => (await Bun.sleep(5), 7))).toBe(7);
            await expect(Ui.step("Connect", async () => Promise.reject(new Error("no route")))).rejects.toThrow("no route");
        }, 40);
        expect(shown).toContain("\r◒  Read the config of a device…");
        expect(shown).toContain("◇  Read the config of a device…\n");
        expect(shown).toEndWith("■  Connect\n");
    });

    test("puts other text above its message, and shows the seconds", async () => {
        const now = Date.now();
        const { shown } = await terminal(() =>
            Ui.step("Apply", async () => {
                await Bun.sleep(5);
                spyOn(Date, "now").mockReturnValue(now + 3500);
                console.log("the device restarted");
                const close = Ui.blocked("Approve the connection in 1Password");
                close();
                expect(await Ui.step("A step in a step", async () => 1)).toBe(1);
            })
        );
        expect(shown).toContain("\r\x1b[Kthe device restarted\n\r◐  Apply [3s]");
        expect(shown).toContain("\r◒  Approve the connection in 1Password\x1b[K\r\x1b[K\r◓  Apply [3s]");
        expect(shown).not.toContain("A step in a step");
        expect(shown).toEndWith("◇  Apply [3s]\n");
    });

    test("removes its message before an error stops the command", async () => {
        const { shown, exitCode } = await terminal(() =>
            Ui.step("Apply", async () => {
                await Bun.sleep(5);
                Ui.fail("The device did not answer.");
            })
        );
        expect(shown).toContain("\r\x1b[KThe device did not answer.\n");
        expect(exitCode).toBe(1);
    });

    test("shows a wait only if it is not short, and shows no result", async () => {
        let seen = "";
        const short = await terminal(() => Ui.wait("Read 2 file(s)", async () => 1));
        expect(short.shown).toBe("");

        const long = await terminal(() =>
            Ui.wait("Read 2 file(s)", async () => {
                spyOn(process.stdout, "write").mockImplementation((text) => ((seen += String(text)), true));
                await shows("Read 2 file(s)", () => seen);
            })
        );
        expect(seen).toContain("◒  Read 2 file(s)");
        expect(long.shown).not.toContain("◇");
    });
});

test("the logo is large only if the terminal has enough columns", async () => {
    const logo = () => Ui.logo("Your network in TypeScript.");
    expect((await terminal(logo, 40)).shown).toBe("Your network in TypeScript.\n");
    expect((await terminal(logo, 100)).shown).toContain(`${Ui.LOGO[4]}\n\n  Your network in TypeScript.\n`);
});

test("the start, the notes, and the end have a frame in a terminal, but only their text in a script", async () => {
    const all = () => {
        Ui.intro("New Circuit project");
        Ui.note("cd network", "Next");
        Ui.note("no title");
        Ui.outro("The project is prepared.");
    };
    expect((await terminal(all)).shown).toMatch(/┌ +New Circuit project[^]*Next ─+[^]*cd network[^]*└ +The project is prepared\./);

    let text = "";
    spyOn(console, "log").mockImplementation((line) => void (text += `${line}\n`));
    all();
    Ui.logo("no logo");
    Ui.blocked("no terminal")();
    mock.restore();
    expect(text).toBe("Next\ncd network\nno title\nThe project is prepared.\n");
});

test("the table divides a word that is longer than the last column", () => {
    Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
    Object.defineProperty(process.stdout, "columns", { value: 30, configurable: true });
    const table = plain(Ui.table([{ title: "A" }, { title: "B" }], [["x", `in ${"0123456789".repeat(4)}`]]));
    expect(table).toContain("│ x │ in ");
    expect(table).toContain("│   │ 0123456789");
});
