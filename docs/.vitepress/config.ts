import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { defineConfig } from "vitepress";
import type { DefaultTheme } from "vitepress";
import circuit from "../../package.json";
import { Academy } from "./academy.ts";
import { Fields } from "./fields.ts";
import { Seo } from "./seo.ts";
import { Progress } from "./theme/academy/progress.ts";

const repository = circuit.repository.url.replace(/^git\+/, "").replace(/\.git$/, "");

const sidebar: DefaultTheme.SidebarItem[] = [
    {
        text: "Get started",
        items: [
            { text: "Introduction", link: "/guide/introduction" },
            { text: "Install", link: "/guide/install" },
            { text: "Your first project", link: "/guide/project" },
            { text: "Example projects", link: "/guide/examples" },
        ],
    },
    {
        text: "Write a project",
        items: [
            { text: "Rules", link: "/guide/rules" },
            { text: "Parts and merge", link: "/guide/parts" },
            { text: "BGP communities", link: "/guide/communities" },
            { text: "Quality of service", link: "/guide/qos" },
            { text: "Checks", link: "/guide/checks" },
            { text: "Secrets", link: "/guide/secrets" },
            { text: "Your own adapter", link: "/guide/adapters" },
            { text: "Use an AI agent", link: "/guide/agents" },
        ],
    },
    {
        text: "Run it",
        items: [
            { text: "Make a change", link: "/guide/apply" },
            { text: "Run in CI", link: "/guide/ci" },
            { text: "Studio", link: "/studio/" },
            { text: "Studio tools", link: "/studio/tools" },
            { text: "Hosting", link: "/studio/hosting" },
        ],
    },
    {
        text: "Integrations",
        items: [
            { text: "How sync works", link: "/integrations/" },
            { text: "NetBox", link: "/integrations/netbox" },
            { text: "LibreNMS", link: "/integrations/librenms" },
            { text: "PeeringDB", link: "/integrations/peeringdb" },
            { text: "Prometheus", link: "/integrations/prometheus" },
            { text: "1Password", link: "/integrations/1password" },
        ],
    },
    {
        text: "Reference",
        items: [
            { text: "The circuit command", link: "/reference/cli" },
            {
                text: "Platforms",
                link: "/reference/platforms",
                collapsed: true,
                items: [
                    { text: "RouterOS", link: "/reference/routeros" },
                    { text: "VRP", link: "/reference/vrp" },
                    { text: "Raisecom ROS", link: "/reference/raisecom-ros" },
                    { text: "Junos", link: "/reference/junos" },
                    { text: "FortiOS", link: "/reference/fortios" },
                    { text: "EOS", link: "/reference/eos" },
                ],
            },
            { text: "All fields", collapsed: true, items: Fields.SIDEBAR },
            { text: "Standards", link: "/reference/standards" },
            { text: "Glossary", link: "/reference/glossary" },
            { text: "FAQ", link: "/guide/faq" },
            { text: "The model", link: "/reference/model" },
        ],
    },
    {
        text: "About",
        items: [
            { text: "Contributing", link: "/contributing" },
            { text: "License and credits", link: "/license" },
        ],
    },
];

/** The new address of each page that moved. */
const MOVED: Record<string, string> = {
    "guide/cli": "/reference/cli",
    "guide/glossary": "/reference/glossary",
    "platforms/index": "/reference/platforms",
    "platforms/features": "/reference/platforms#feature-matrix",
    credits: "/license#credits",
    "studio/graph": "/studio/#the-graph",
    "studio/tables": "/studio/#look-things-up",
    "studio/changes": "/studio/#review-a-change",
    "studio/secrets": "/guide/secrets#in-studio",
};

const DEFAULT_BRANCH = "main";
const PATH_OF_LICENSE = `blob/${DEFAULT_BRANCH}/LICENSE`;
const DEEPEST_HEADING_IN_OUTLINE = 3;

const redirect = (to: string) =>
    `<!doctype html><meta charset="utf-8"><title>Moved</title><meta name="robots" content="noindex"><link rel="canonical" href="${to}"><meta http-equiv="refresh" content="0; url=${to}"><script>location.replace(${JSON.stringify(to)} + (location.hash && !${JSON.stringify(to)}.includes("#") ? location.hash : ""))</script><a href="${to}">This page moved.</a>\n`;

export default defineConfig({
    title: "Circuit",
    description: circuit.description,
    lang: "en",
    cleanUrls: true,
    lastUpdated: true,

    sitemap: {
        hostname: circuit.homepage,
    },

    head: [
        ["meta", { name: "author", content: circuit.author.name }],
        ["meta", { name: "robots", content: "index, follow, max-image-preview:large, max-snippet:-1" }],
        ["meta", { name: "theme-color", content: "#0a47b8" }],
        ["link", { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" }],
        ["link", { rel: "preload", href: "/fonts/special-gothic-latin.woff2", as: "font", type: "font/woff2", crossorigin: "" }],
        ["script", {}, Progress.LOCK_SCRIPT],
    ],

    transformPageData(pageData, { siteConfig }) {
        if (pageData.frontmatter.description || pageData.isNotFound) return;

        if (pageData.params) {
            pageData.title = `${pageData.params.title} fields`;
            pageData.description = pageData.params.description;
            return;
        }

        const description = Seo.describe(`${siteConfig.srcDir}/${pageData.relativePath}`);
        if (description) pageData.description = description;
    },

    buildEnd({ outDir }) {
        for (const [from, to] of Object.entries(MOVED)) {
            mkdirSync(dirname(join(outDir, from)), { recursive: true });
            writeFileSync(join(outDir, `${from}.html`), redirect(to));
        }
        mkdirSync(join(outDir, "skills/circuit-adapter"), { recursive: true });
        copyFileSync(join(import.meta.dirname, "../../src/cli/adapter-skill.md"), join(outDir, "skills/circuit-adapter/SKILL.md"));
    },
    transformHead: ({ pageData }) =>
        Seo.head(pageData, {
            hostname: circuit.homepage,
            name: "Circuit",
            description: circuit.description,
            repository,
            license: `${repository}/${PATH_OF_LICENSE}`,
            version: circuit.version,
            sidebar: [...sidebar, ...Academy.SIDEBAR],
        }),

    markdown: {
        theme: { light: "github-dark", dark: "github-dark" },
        container: { infoLabel: "NOTE", tipLabel: "NOTE", warningLabel: "CAUTION" },
        preConfig(md) {
            const fence = md.renderer.rules.fence!;
            md.renderer.rules.fence = (tokens, index, options, env, self) => {
                const token = tokens[index]!;
                token.content = token.content.replace(/^[ \t]*\/\/ #(?:end)?region [\w-]+\n/gm, "");
                return fence(tokens, index, options, env, self);
            };
        },
    },

    themeConfig: {
        nav: [
            { text: "Guide", link: "/guide/introduction" },
            { text: "Academy", link: "/academy/", activeMatch: "^/academy/" },
            { text: "Studio", link: "/studio/" },
            { text: "Reference", link: "/reference/cli" },
            { text: "Releases", link: `${repository}/releases` },
        ],

        sidebar: { "/academy/": Academy.SIDEBAR, "/": sidebar },

        socialLinks: [{ icon: "github", link: repository }],

        editLink: {
            pattern: `${repository}/edit/${DEFAULT_BRANCH}/docs/:path`,
        },

        outline: { level: [2, DEEPEST_HEADING_IN_OUTLINE], label: "On this page" },

        search: {
            provider: "local",
            options: {
                translations: { button: { buttonText: "Search docs" } },
            },
        },

        footer: {
            message: "Circuit uses the Business Source License 1.1.",
            copyright: "Copyright 2026 PT Hobimu Jadi Cuan.",
        },
    },
});
