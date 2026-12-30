import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { commentsOf } from "../scripts/text/comments";
import { Address } from "../src/core/address";

const root = join(import.meta.dir, "..");

const files = spawnSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" })
    .stdout.split("\n")
    .filter((file) => file && existsSync(join(root, file)));

const SET_ELSEWHERE = [".claude/skills/", ".github/", ".vale/", "docs/public/", "examples/", "test/fixtures/"];
const setElsewhere = (path: string) => SET_ELSEWHERE.some((prefix) => `${path}/`.startsWith(prefix));

const read = (file: string) => readFileSync(join(root, file), "utf8");

describe("layout", () => {
    test("each folder has a minimum of two files or folders", () => {
        const children = new Map<string, Set<string>>();
        for (const file of files) {
            const parts = file.split("/");
            for (let depth = 1; depth < parts.length; depth++) {
                const folder = parts.slice(0, depth).join("/");
                children.set(folder, (children.get(folder) ?? new Set()).add(parts[depth]!));
            }
        }

        const lonely = [...children]
            .filter(([folder, inside]) => inside.size === 1 && !setElsewhere(folder))
            .map(([folder, inside]) => `${folder}/ holds only ${[...inside][0]}. Move it up a level.`);

        expect(lonely).toEqual([]);
    });

    test("file and folder names are kebab-case", () => {
        const standard =
            /^(README|AGENTS|TRAPS|SKILL|LICENSE|DESIGN|DECISIONS|PRODUCT|SECURITY|CODE_OF_CONDUCT|CONTRIBUTING)(\.md)?$|^CNAME$/;
        const kebab = /^[a-z0-9]+([.-][a-z0-9]+)*$/;

        const wrong = new Set<string>();
        for (const file of files) {
            if (setElsewhere(file) && !file.startsWith("examples/")) continue;

            const name = basename(file);
            const stem = name.replace(/^\./, "").replace(/\.[^.]+$/, "");
            const vue = existsSync(join(root, dirname(file), `${stem}.vue`));
            const route = /^\[[a-z]+\](\.paths)?$/.test(stem);
            const fine = standard.test(name) || extname(name) === ".vue" || vue || route || kebab.test(stem);
            if (!fine) wrong.add(`${file}: name it in kebab-case.`);

            for (const folder of dirname(file).split("/")) {
                if (folder !== "." && !kebab.test(folder.replace(/^\./, "")))
                    wrong.add(`${dirname(file)}/: name the folder ${folder} in kebab-case.`);
            }
        }

        expect([...wrong]).toEqual([]);
    });
});

describe("agent instructions", () => {
    const instructions = files.filter((file) => basename(file) === "AGENTS.md" || file.endsWith("/SKILL.md"));

    test("the repo has no CLAUDE.md, because it stops the use of AGENTS.md", () => {
        expect(files.filter((file) => /^CLAUDE(\.local)?\.md$/.test(basename(file)))).toEqual([]);
    });

    test("each AGENTS.md is short", () => {
        const long = instructions
            .filter((file) => basename(file) === "AGENTS.md")
            .map((file) => ({ file, bytes: readFileSync(join(root, file)).length, most: file === "AGENTS.md" ? 9000 : 3000 }))
            .filter(({ bytes, most }) => bytes > most)
            .map(
                ({ file, bytes, most }) =>
                    `${file} is ${bytes} bytes, more than ${most}. Move what only one folder needs into that folder's AGENTS.md.`
            );

        expect(long).toEqual([]);
    });

    test("each path in them is correct", () => {
        const missing: string[] = [];
        for (const file of instructions) {
            const text = read(file);
            for (const [, path] of text.matchAll(/`([\w.@-]+\/[\w./@-]*)`/g)) {
                if (!path || /^[a-z]+:\/\//.test(path) || path.startsWith("@")) continue;

                const here = join(root, dirname(file), path);
                if (!existsSync(join(root, path)) && !existsSync(here))
                    missing.push(`${file}: \`${path}\` doesn't exist. Fix the path or remove it.`);
            }
        }

        expect(missing).toEqual([]);
    });

    test(".claude/settings.json has no deprecated setting", () => {
        const replaced: Record<string, string> = {
            includeCoAuthoredBy: "attribution",
            disableArtifact: "enableArtifact",
            keybindingFlavor: "nothing, it has no effect",
            permissionExplainerEnabled: "nothing, it was removed",
            taskOutputMaxChars: "nothing, it was removed",
            teammateDefaultModel: "nothing, it was removed",
        };
        const settings = JSON.parse(read(".claude/settings.json")) as Record<string, unknown>;

        const old = Object.keys(settings)
            .filter((key) => key in replaced)
            .map((key) => `.claude/settings.json: ${key} is deprecated. Use ${replaced[key]}.`);

        expect(old).toEqual([]);
    });
});

test("each decision has a different number, and each reference is to a decision that is there", () => {
    const decisions = [...read("DECISIONS.md").matchAll(/^- \*\*(\d+)\.\*\*/gm)].map((match) => match[1]!);
    const twice = decisions.filter((number, index) => decisions.indexOf(number) !== index);
    const REPLACED = ["59"];

    const missing = files
        .filter((file) => /\.(md|ts|vue|yml)$/.test(file) && !file.startsWith("test/fixtures/"))
        .flatMap((file) =>
            [...read(file).matchAll(/\bdecisions? (\d+)\b/g)]
                .filter(([, number]) => !decisions.includes(number!) && !REPLACED.includes(number!))
                .map(([, number]) => `${file}: DECISIONS.md has no decision ${number}.`)
        );

    expect({ twice, missing }).toEqual({ twice: [], missing: [] });
});

test("a workflow pins each action to a commit and each Docker image to a checksum", () => {
    const loose: string[] = [];
    for (const file of files.filter((file) => file.startsWith(".github/workflows/"))) {
        for (const [, uses] of read(file).matchAll(/uses:\s*(\S+)/g)) {
            if (uses!.startsWith("./")) continue;
            if (uses!.startsWith("docker://")) {
                if (!/:[^/@]+@sha256:[0-9a-f]{64}$/.test(uses!))
                    loose.push(`${file}: ${uses}. Pin it to a tag and its digest, as docker://image:tag@sha256:<digest>.`);
            } else if (!/@[0-9a-f]{40}$/.test(uses!)) {
                loose.push(`${file}: ${uses}. Pin it to a commit SHA, with the version in a comment.`);
            }
        }
    }

    expect(loose).toEqual([]);
});

test("each region of an example is on a page, and each page includes a region that is there", () => {
    const included = new Set<string>();
    const wrong: string[] = [];

    for (const page of files.filter((file) => file.startsWith("docs/") && file.endsWith(".md"))) {
        for (const [, path, name] of read(page).matchAll(/^<<< @\/\.\.\/(\S+?)#([\w-]+)\s*$/gm)) {
            included.add(`${path}#${name}`);
            const text = existsSync(join(root, path!)) ? read(path!) : "";
            if (!text.includes(`// #region ${name}\n`) || !text.includes(`// #endregion ${name}\n`))
                wrong.push(`${page}: ${path} has no region ${name}`);
        }
    }

    for (const example of files.filter((file) => file.startsWith("examples/") && file.endsWith(".ts"))) {
        for (const [, name] of read(example).matchAll(/^\s*\/\/ #region ([\w-]+)$/gm)) {
            if (!included.has(`${example}#${name}`)) wrong.push(`${example}: region ${name} is on no page`);
        }
    }

    expect(wrong).toEqual([]);
});

describe("code", () => {
    const code = files.filter(
        (file) => /^src\/.+\.ts$/.test(file) && !/^src\/(config|studio\/app)\//.test(file) && !file.endsWith(".generated.ts")
    );
    const squash = (name: string) => name.replace(/[^a-z0-9]/gi, "").toLowerCase();
    const platformFolders = new Set(files.flatMap((file) => /^src\/platforms\/([^/]+)\//.exec(file)?.[1] ?? []));

    const classes = (text: string) =>
        [...text.matchAll(/^(export )?(?:abstract )?class (\w+)[^\n]*?(?:\{\}$|\{\n([\s\S]*?)^\}(?=\n$))/gm)].map(
            ([, exported, name, body]) => ({
                exported: Boolean(exported),
                name: name!,
                body: body ?? "",
            })
        );

    const platformOf = (file: string) => {
        const folder = /^src\/platforms\/[^/]+\//.exec(file)?.[0];
        if (!folder) return;

        return classes(read(`${folder}index.ts`)).find((found) => found.exported)?.name;
    };

    test("a file has only classes and types, and one class has the name of the file", () => {
        const data = ["logos.ts", "models.ts", "panels.ts", "version.ts"];

        const wrong: string[] = [];
        for (const file of code) {
            const text = read(file);
            const values = [...text.matchAll(/^(?:export )?(?:async )?(?:function|const|let|var) (\w+)\s*[=:(<]/gm)].map(
                ([, name]) => name
            );
            if (values.length && !data.includes(basename(file)))
                wrong.push(`${file}: make ${values.join(", ")} static on the file's class.`);

            const stem = basename(file) === "index.ts" ? basename(dirname(file)) : basename(file, ".ts");
            const exported = classes(text).filter((found) => found.exported);
            if (exported.length && !exported.some((found) => squash(found.name).includes(squash(stem))))
                wrong.push(`${file}: name one of ${exported.map((found) => found.name).join(", ")} after the file, ${stem}.`);
        }

        expect(wrong).toEqual([]);
    });

    test("the name of a class of a platform starts with the name of the platform", () => {
        const wrong = code.flatMap((file) => {
            const platform = platformOf(file);
            return classes(read(file))
                .filter((found) => platform && found.exported && !found.name.startsWith(platform))
                .map((found) => `${file}: name ${found.name} ${platform}${found.name}.`);
        });

        expect(wrong).toEqual([]);
    });

    test("the name of a member does not contain the name of its class", () => {
        const member = /^ {4}(?:(?:private|protected|public|static|readonly|async|override|abstract|get|set) )*#?(\w+)\s*[(<=:?!]/gm;

        const wrong: string[] = [];
        for (const file of code) {
            const platform = platformOf(file);
            for (const found of classes(read(file))) {
                const job = platform && found.name !== platform ? found.name.slice(platform.length) : found.name;
                const words = [squash(job), squash(job).replace(/s$/, "")].filter((word) => word.length > 2);
                for (const [, name] of found.body.matchAll(member)) {
                    if (name !== "constructor" && words.some((word) => squash(name!).includes(word)))
                        wrong.push(`${file}: ${found.name}.${name} repeats ${job}.`);
                }
            }
        }

        expect(wrong).toEqual([]);
    });

    test("the syntax of a vendor is only in the adapter of its platform", () => {
        const SHARED = new Set(["index", "models", "panels"]);
        const wrong = files
            .filter((file) => /^src\/.+\.(ts|vue)$/.test(file))
            .flatMap((file) =>
                [...read(file).matchAll(/from "(\.[^"]+)"/g)].flatMap(([, path]) => {
                    const target = join(dirname(file), path!).split("/");
                    if (target[1] !== "platforms" || !platformFolders.has(target[2]!) || file.startsWith(`src/platforms/${target[2]}/`))
                        return [];

                    const shared = SHARED.has(target[3] ?? "index") && !platformFolders.has(file.split("/")[2]!);
                    return shared ? [] : [`${file}: do not import ${path}. Only src/platforms/${target[2]}/ can use this file.`];
                })
            );

        expect(wrong).toEqual([]);
    });

    test("a part of Circuit does not import the parts that use it", () => {
        const CAN_IMPORT: Record<string, string[]> = {
            config: ["platforms"],
            core: ["config"],
            checks: ["config", "core", "platforms"],
            transport: ["core"],
            platforms: ["config", "core", "transport"],
            integrations: ["config", "core", "platforms"],
            studio: ["checks", "config", "core", "integrations", "platforms", "transport"],
        };
        const wrong = files
            .filter((file) => /^src\/[^/]+\/.+\.(ts|vue)$/.test(file))
            .flatMap((file) => {
                const part = file.split("/")[1]!;
                const allowed = CAN_IMPORT[part];
                return [...read(file).matchAll(/(?:from|import\() ?"(\.[^"]+)"/g)].flatMap(([, path]) => {
                    const [, target, inside] = join(dirname(file), path!).split("/");
                    const fine = !allowed || !inside || target === part || allowed.includes(target!);
                    return fine ? [] : [`${file}: src/${part}/ does not use src/${target}/, thus do not import ${path}.`];
                });
            });

        expect(wrong).toEqual([]);
    });

    test("the language in src/config is functions and types", () => {
        const wrong = files.filter((file) => file.startsWith("src/config/") && /^(export )?(abstract )?class /m.test(read(file)));

        expect(wrong).toEqual([]);
    });

    const projectSamples = () => [
        ...files.filter((file) => /^examples\/.+\.ts$/.test(file)).map((file) => ({ file, text: read(file) })),
        ...files
            .filter((file) => (file.startsWith("docs/") && file.endsWith(".md")) || file === "README.md")
            .flatMap((file) =>
                [...read(file).matchAll(/^ *```ts\b.*\n([\s\S]*?)^ *```$/gm)].map((match) => ({
                    file,
                    text: match[1]!.replace(/\/\/.*$/gm, ""),
                }))
            ),
    ];

    test("an example of a project has no cast", () => {
        const wrong = projectSamples().filter(({ text }) => /\bas (?:const|any|unknown|[A-Z]\w*)\b|\bsatisfies\b/.test(text));

        expect(wrong.map(({ file }) => file)).toEqual([]);
    });

    test("an example of a project does not write a feature that is off", () => {
        const wrong = projectSamples().filter(({ text }) => /\benabled: false\b/.test(text));

        expect(wrong.map(({ file }) => file)).toEqual([]);
    });

    test("each platform has its models, their panels, and its traps", () => {
        const folders = [...new Set(files.filter((file) => /^src\/platforms\/[^/]+\//.test(file)).map((file) => dirname(file)))];
        const missing = folders.flatMap((folder) =>
            ["index.ts", "models.ts", "panels.ts", "TRAPS.md"]
                .filter((name) => !files.includes(`${folder}/${name}`))
                .map((name) => `${folder}/${name}`)
        );

        expect(missing).toEqual([]);
    });
});

describe("comments", () => {
    const code = files.filter(
        (file) => /\.(ts|js|mjs|vue)$/.test(file) && !file.startsWith("test/fixtures/") && !file.endsWith(".generated.ts")
    );
    const linesOf = (text: string) =>
        text.split("\n").map((line) => line.replace(/^\s*(?:\/\/|\/\*+|\*\/|\*)? ?/, "").replace(/\s*\*\/$/, ""));
    const comments = code.flatMap((file) => commentsOf(file, read(file)).map(({ line, text }) => ({ file, line, lines: linesOf(text) })));

    test("a comment is not a banner", () => {
        const wrong = comments
            .filter((comment) => comment.lines.some((line) => /^\s*[-=*#~_]{3,}\s*$/.test(line)))
            .map((comment) => `${comment.file}:${comment.line}`);

        expect(wrong).toEqual([]);
    });

    test("the documentation of a field has a maximum of 1000 characters", () => {
        const MOST = 1000;
        const wrong = comments
            .map((comment) => ({
                ...comment,
                length: comment.lines
                    .join(" ")
                    .replace(/```.*?```/g, "")
                    .replace(/`[^`]*`/g, "code").length,
            }))
            .filter(({ length }) => length > MOST)
            .map(({ file, line, length }) => `${file}:${line} has ${length} characters.`);

        expect(wrong).toEqual([]);
    });

    test("a paragraph is one line of the file", () => {
        const block = /^\s*([-*+]\s|\d+\.\s|[|#>]|<|:::|```|!\[|\[[^\]]+\]:)/;
        const wrapped = (lines: string[]) => {
            let fenced = false;
            let tag = false;
            return lines.flatMap((line, index) => {
                if (/^\s*```/.test(line)) fenced = !fenced;
                if (/^\s*<[A-Za-z]/.test(line)) tag = !/>\s*$/.test(line);
                else if (tag && />\s*$/.test(line)) tag = false;

                const next = lines[index + 1];
                const ends = /[.:!?;,)`\]>]$|^\s*$/.test(line);
                const plain = (text: string) => text.trim() && !block.test(text) && !/^\s{2,}/.test(text);
                return !fenced && !tag && next !== undefined && !ends && plain(line) && plain(next) ? [index] : [];
            });
        };
        const withoutFrontmatter = (page: string) => page.replace(/^---\n[\s\S]*?\n---\n/, "").split("\n");

        const pages = files.filter((file) => file.endsWith(".md") && !file.startsWith("test/fixtures/"));
        const wrong = [
            ...pages.flatMap((file) => wrapped(withoutFrontmatter(read(file))).map((index) => `${file}, line ${index + 1}`)),
            ...comments.flatMap((comment) => wrapped(comment.lines).map((index) => `${comment.file}:${comment.line + index}`)),
        ];

        expect(wrong).toEqual([]);
    });
});

describe("samples", () => {
    const samples = files
        .filter(
            (file) =>
                /^(docs|examples|src|test)\/.+\.(md|ts|vue|json|txt|html)$/.test(file) &&
                !file.startsWith("test/fixtures/v0/") &&
                !["test/repo.test.ts", "src/core/address.ts"].includes(file)
        )
        .map((file) => ({ file, lines: read(file).split("\n") }));

    const found = (patterns: RegExp[]) =>
        samples.flatMap(({ file, lines }) =>
            lines.flatMap((text, index) =>
                patterns.flatMap((pattern) => [...text.matchAll(pattern)].map((match) => ({ file, lines, index, match })))
            )
        );

    test("a public address is a documentation address", () => {
        const DOCUMENTATION = {
            ipv4: "192.0.2.0/24, 198.51.100.0/24, or 203.0.113.0/24 (RFC 5737)",
            ipv6: "2001:db8::/32 (RFC 3849) or 3fff::/20 (RFC 9637)",
        };
        const REAL: Record<string, string[]> = {
            "docs/academy/beginner/ip-addresses.md": ["16.16.16.16"],
            "docs/academy/professional/routing-security.md": ["208.65.153.0/24", "208.65.152.0/22"],
            "examples/single-site/sites/home/router.ts": ["1.1.1.1", "1.0.0.1"],
            "docs/guide/rules.md": ["64:ff9b::/96"],
            "src/checks/nat64.ts": ["64:ff9b::/96"],
            "src/config/firewall.ts": ["64:ff9b::/96"],
            "src/config/services.ts": ["64:ff9b::/96"],
            "src/platforms/fortios/plan.ts": ["64:ff9b::/96"],
            "test/platforms/nat64.test.ts": ["64:ff9b::/96", "64:ff9b::"],
            "src/platforms/raisecom-ros/policies.ts": ["128.0.0.0/1"],
            "src/platforms/raisecom-ros/TRAPS.md": ["128.0.0.0/1"],
            "test/platforms/raisecom-ros-bgp.test.ts": ["128.0.0.0/1"],
            "test/core/address.test.ts": ["192.31.196.1", "192.0.0.9", "2620:4f:8000::1", "2001:1::1", "64:ff9b::c000:201"],
        };

        const IPV4 = /(?<![\w.])\d{1,3}(?:\.\d{1,3}){3}(?:\/\d{1,2})?(?!\w|\.\d)/g;
        const IPV6 = /(?<![\w:.])[\da-f]*:[\da-f:]*:[\da-f]*(?:\/\d{1,3})?(?![\w:]|\.\d)/gi;

        const wrong = found([IPV4, IPV6]).flatMap(({ file, index, match: [value] }) => {
            const prefix = Address.isCidr(value) ? value : `${value.split("/")[0]}/${Address.bits(Address.family(value))}`;
            if (!Address.isCidr(prefix) || REAL[file]?.includes(value)) return [];

            const { first, last, family } = Address.range(prefix);
            const ends = [first, last].map((end) => Address.fromNumber(end, family));
            if (!ends.some((end) => Address.isGlobal(end))) return [];

            return [`${file}:${index + 1}: ${value} is a real address. Use one from ${DOCUMENTATION[family]}.`];
        });

        expect(wrong).toEqual([]);
    });

    test("a real AS number has the name of its network near it", () => {
        const UNHELD: [number, number][] = [
            [0, 0],
            [23456, 23456],
            [64496, 65551],
            [4200000000, 4294967295],
        ];
        const NETWORKS: Record<number, string> = {
            174: "Cogent",
            701: "Verizon",
            1299: "Arelion",
            2906: "Netflix",
            3356: "Lumen",
            3491: "PCCW",
            6695: "DE-CIX",
            6777: "AMS-IX",
            6939: "Hurricane Electric",
            13335: "Cloudflare",
            15169: "Google",
            17557: "Pakistan Telecom",
            20940: "Akamai",
            27776: "El Boldo",
            33154: "DQE",
            34165: "Novaram",
            36561: "YouTube",
            43023: "iGP Tech",
            54113: "Fastly",
            135975: "Sea Gem",
            274016: "Terramix",
            329604: "Elemech",
            396531: "Allegheny",
            402237: "Aluxis",
        };
        const ASN = [
            /\bASN? ?(\d+)\b|\bas(\d+)\b/g,
            /\b(?:[a-z]+[._-])?asn?["']?\s*[:=]\s*(\d+)\b/g,
            /\b(?:[a-z]+-as|as-number|autonomous-system|router bgp|set as)\s+(\d+)\b/g,
            /(?<![\w:.])(\d+):\d+(?::\d+)?(?![\w:]|\.\d)/g,
        ];
        const notCommunity = (text: string, line: string) => /^([01]?\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(text) || /\bports:/.test(line);
        const squash = (text: string) => text.toLowerCase().replace(/[\s_-]+/g, " ");

        const blockOf = (lines: string[], index: number) => {
            const start = lines.findLastIndex((line, at) => at < index && !line.trim()) + 1;
            const end = lines.findIndex((line, at) => at > index && !line.trim());
            return squash(lines.slice(start, end === -1 ? undefined : end).join(" "));
        };

        const real = found(ASN)
            .map(({ file, lines, index, match: [text, first, second] }) => ({ file, lines, index, text, asn: Number(first ?? second) }))
            .filter(({ asn }) => !UNHELD.some(([low, high]) => asn >= low && asn <= high))
            .filter(({ lines, index, text }) => !/^\d/.test(text) || !notCommunity(text, lines[index]!));

        const named = new Set(
            real
                .filter(({ lines, index, asn }) => NETWORKS[asn] && blockOf(lines, index).includes(squash(NETWORKS[asn])))
                .map(({ file, asn }) => `${file} ${asn}`)
        );

        const wrong = real
            .filter(({ file, asn }) => !named.has(`${file} ${asn}`))
            .map(({ file, index, asn }) =>
                NETWORKS[asn]
                    ? `${file}:${index + 1}: AS${asn} is ${NETWORKS[asn]}'s. Write the name next to it once in this file.`
                    : `${file}:${index + 1}: AS${asn} is no documentation or private AS number. Use AS64500 for your network, or one from AS64496 to AS64511 (RFC 5398) for another. For a real network, write its name next to it and add both to NETWORKS in test/repo.test.ts.`
            );

        expect(wrong).toEqual([]);
    });

    test("a content provider is a peer, not a customer or a tenant", () => {
        const CONTENT: Record<number, string> = {
            2906: "Netflix",
            8075: "Microsoft",
            13335: "Cloudflare",
            15169: "Google",
            16509: "Amazon",
            20940: "Akamai",
            32934: "Meta",
            36561: "YouTube",
            54113: "Fastly",
            396986: "ByteDance",
        };
        const FIX = "A content provider is only a peer: name a little-known network instead, and list it in docs/license.md.";
        const names = Object.values(CONTENT).join("|");
        const inTenant = new RegExp(`\\b(?:${names})\\b|\\bremote_as:\\s*(?:${Object.keys(CONTENT).join("|")})\\b`, "gi");
        const tenantPath = new RegExp(`\\btenants/(?:${names})\\.ts\\b`, "gi");

        const objectAround = (text: string, at: number) => {
            let start = at;
            for (let depth = 0; start > 0; start--) {
                if (text[start] === "}") depth++;
                if (text[start] === "{" && depth-- === 0) break;
            }
            let end = at;
            for (let depth = 0; end < text.length; end++) {
                if (text[end] === "{") depth++;
                if (text[end] === "}" && depth-- === 0) break;
            }
            return text.slice(start, end + 1);
        };
        const lineOf = (text: string, at: number) => text.slice(0, at).split("\n").length;

        const wrong = samples.flatMap(({ file, lines }) => {
            const text = lines.join("\n");
            const tenants = /^examples\/[^/]+\/tenants\//.test(file) ? [...text.matchAll(inTenant)] : [];
            const asTenant = [...tenants, ...text.matchAll(tenantPath)].map(
                (match) => `${file}:${lineOf(text, match.index)}: ${match[0]} is a tenant. ${FIX}`
            );
            const asCustomer = [...text.matchAll(/\brole:\s*["']customer["']/g)].flatMap((match) => {
                const asn = Number(/\bremote_as:\s*(\d+)/.exec(objectAround(text, match.index))?.[1]);
                return CONTENT[asn] ? [`${file}:${lineOf(text, match.index)}: ${CONTENT[asn]}, AS${asn}, is a BGP customer. ${FIX}`] : [];
            });
            return [...asTenant, ...asCustomer];
        });

        expect(wrong).toEqual([]);
    });

    test("a name is real, not a placeholder", () => {
        const PLACEHOLDER =
            /\b(?:(?:transit|customer|peer|isp|provider|upstream|downstream|carrier|member|tenant|exchange|partner)(?:[-_][a-z]|[-_]?\d+)|foo|foobar|baz|qux|quux)\b/gi;
        const LEFT = ["test/checks/built-in.test.ts", "test/checks/v0-examples.test.ts", "test/platforms/junos-golden.test.ts"];

        const wrong = found([PLACEHOLDER])
            .filter(({ file }) => !LEFT.includes(file))
            .map(
                ({ file, index, match: [name] }) =>
                    `${file}:${index + 1}: ${name} is a placeholder. Name a real network, such as hurricane-electric for AS6939.`
            );

        expect(wrong).toEqual([]);
    });
});
