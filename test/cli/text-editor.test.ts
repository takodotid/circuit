import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { EditorBuffer, TextEditor } from "../../src/cli/text-editor";
import type { TerminalInput, TerminalOutput } from "../../src/cli/text-editor";

describe("keys", () => {
    test("the editor knows the arrows, `Home`, `End`, `Delete`, and the control keys", () => {
        expect(TextEditor.keys("\x1b[A\x1b[B\x1b[C\x1b[D\x1b[H\x1b[F\x1b[3~\x1b[5~\x1b[6~").map((key) => key.kind)).toEqual([
            "up",
            "down",
            "right",
            "left",
            "home",
            "end",
            "delete",
            "page-up",
            "page-down",
        ]);
        expect(TextEditor.keys("\x13\x11\r\x7f").map((key) => key.kind)).toEqual(["save", "quit", "enter", "backspace"]);
        expect(TextEditor.keys("\x18").map((key) => key.kind)).toEqual(["quit"]);
    });

    test("`Esc` closes the editor, but not when it is the start of a sequence", () => {
        expect(TextEditor.keys("\x1b")).toEqual([{ kind: "quit" }]);
        expect(TextEditor.keys("\x1b[A")).toEqual([{ kind: "up" }]);
    });

    test("the text stays together, and `\\r\\n` is one `Enter`", () => {
        expect(TextEditor.keys("ab\r\ncd")).toEqual([{ kind: "text", text: "ab" }, { kind: "enter" }, { kind: "text", text: "cd" }]);
    });

    test("the pasted data is text, although it contains lines and control sequences", () => {
        expect(TextEditor.keys("\x1b[200~A=1\r\nB=\x1b2\x1b[201~")).toEqual([{ kind: "text", text: "A=1\r\nB=\x1b2" }]);
    });

    test("the editor ignores an unknown sequence, and reads the keys after it", () => {
        expect(TextEditor.keys("\x1b[1;5Cx\x1b[99zy")).toEqual([
            { kind: "right" },
            { kind: "text", text: "x" },
            { kind: "text", text: "y" },
        ]);
    });
});

describe("the buffer", () => {
    test("you can add text, add a line, and remove characters", () => {
        const buffer = new EditorBuffer("A=1\nB=2\n");
        buffer.move("end");
        buffer.insert("0");
        buffer.newline();
        buffer.insert("C=3");
        expect(buffer.text()).toBe("A=10\nC=3\nB=2\n");

        buffer.move("home");
        buffer.backspace();
        expect(buffer.text()).toBe("A=10C=3\nB=2\n");
        buffer.delete();
        expect(buffer.text()).toBe("A=10=3\nB=2\n");
        expect(buffer.modified).toBe(true);
    });

    test("the pasted lines go to the position of the cursor", () => {
        const buffer = new EditorBuffer("X=\n");
        buffer.move("end");
        buffer.insert("a\r\nY=b\nZ=");
        expect(buffer.text()).toBe("X=a\nY=b\nZ=\n");
        expect([buffer.row, buffer.col]).toEqual([2, 2]);
    });

    test("at the end of a line, `Delete` and `Backspace` put two lines together, and the arrows go to the next line", () => {
        const buffer = new EditorBuffer("a\nb\nc\n");
        buffer.move("end");
        buffer.delete();
        expect(buffer.text()).toBe("ab\nc\n");

        buffer.move("end");
        buffer.move("right");
        expect([buffer.row, buffer.col]).toEqual([1, 0]);
        buffer.move("left");
        expect([buffer.row, buffer.col]).toEqual([0, 2]);

        buffer.move("right");
        buffer.backspace();
        expect(buffer.text()).toBe("abc\n");
        expect([buffer.row, buffer.col]).toEqual([0, 2]);
    });

    test("at the start and at the end of the text, `Backspace` and `Delete` change nothing", () => {
        const buffer = new EditorBuffer("a");
        buffer.backspace();
        buffer.move("end");
        buffer.delete();
        expect(buffer.text()).toBe("a\n");
        expect(buffer.modified).toBe(false);
    });

    test("the cursor stays in the text", () => {
        const buffer = new EditorBuffer("long line\nab\n");
        buffer.move("end");
        buffer.move("down");
        expect([buffer.row, buffer.col]).toEqual([1, 2]);
        buffer.move("down", 10);
        buffer.move("right");
        expect([buffer.row, buffer.col]).toEqual([1, 2]);
    });
});

function terminal() {
    const input = Object.assign(new EventEmitter(), {
        raw: false,
        setRawMode(mode: boolean) {
            this.raw = mode;
        },
        resume() {},
        pause() {},
        setEncoding() {},
    });
    const drawn: string[] = [];
    const output = Object.assign(new EventEmitter(), { rows: 10, columns: 40, write: (text: string) => drawn.push(text) > 0 });
    return { input, output, drawn, type: (data: string) => input.emit("data", data) };
}

describe("the editor", () => {
    test("saves with `Ctrl+S`, closes with `Ctrl+Q`, and restores the terminal", async () => {
        const t = terminal();
        const saved: string[] = [];
        const done = TextEditor.open({
            title: "Secrets",
            text: "A=1\n",
            save: (text) => void saved.push(text),
            terminal: { input: t.input as unknown as TerminalInput, output: t.output as unknown as TerminalOutput },
        });

        expect(t.input.raw).toBe(true);
        t.type("\x1b[FB\x13");
        t.type("\x11");
        await done;

        expect(saved).toEqual(["A=1B\n"]);
        expect(t.input.raw).toBe(false);
        expect(t.drawn[0]).toContain("\x1b[?1049h");
        expect(t.drawn.at(-1)).toContain("\x1b[?1049l");
    });

    test("shows the problem if it cannot save, and closes without a save only at the second `Esc`", async () => {
        const t = terminal();
        let left = false;
        const done = TextEditor.open({
            title: "Secrets",
            text: "A=1\n",
            save: () => "line 1: no",
            terminal: { input: t.input as unknown as TerminalInput, output: t.output as unknown as TerminalOutput },
        }).then(() => (left = true));

        t.type("x\x13");
        expect(t.drawn.at(-1)).toContain("Not saved: line 1: no");
        t.type("\x11");
        await Promise.resolve();
        expect(left).toBe(false);
        expect(t.drawn.at(-1)).toContain("Esc again");
        t.type("\x1b");
        await done;
        expect(left).toBe(true);
    });
});
