import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

export const root = join(import.meta.dirname, "..", "..");

const EXTERNAL_OR_DATA = [
    /^LICENSE$/,
    /^test\/fixtures\//,
    /^\.vale\/styles\/Google\//,
    /^\.vale\/styles\/config\//,
    /^docs\/public\/CNAME$/,
    /\.generated\.ts$/,
    /\.(png|webp|svg|woff2|pem|ico|lock|txt)$/,
    /^(?!(?:\.oxlintrc|package)\.json$).*\.json$/,
];

const ACADEMY = /^docs\/(academy\/|\.vitepress\/(theme\/academy\/|academy\.ts$))/;

export const isAcademy = (file: string) => ACADEMY.test(file);

export const repoFiles = () =>
    spawnSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" })
        .stdout.split("\n")
        .filter((file) => file && existsSync(join(root, file)));

const textFiles = () => repoFiles().filter((file) => !EXTERNAL_OR_DATA.some((pattern) => pattern.test(file)));

export const filesIn = (paths: string[]) =>
    textFiles().filter((file) => !paths.length || paths.some((path) => file === path || file.startsWith(`${path.replace(/\/$/, "")}/`)));
