import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { DefaultTheme, HeadConfig, PageData } from "vitepress";
import { Academy } from "./academy.ts";

type Site = {
    hostname: string;
    name: string;
    description: string;
    repository: string;
    license: string;
    version: string;
    sidebar: DefaultTheme.SidebarItem[];
};

export class Seo {
    private static readonly MAX_DESCRIPTION_LENGTH = 160;
    private static readonly ELLIPSIS = "...";

    private static readonly HIDDEN_BEHIND_CHECK = {
        isAccessibleForFree: false,
        hasPart: { "@type": "WebPageElement", isAccessibleForFree: false, cssSelector: ".vp-doc" },
    };

    private static markdownWithIncludes(file: string): string {
        const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n");

        return text.replace(/<!--\s*@include:\s*(\S+?)\s*-->/g, (_, path: string) => {
            try {
                return Seo.markdownWithIncludes(resolve(dirname(file), path.replace(/[#{].*$/, "")));
            } catch {
                return "";
            }
        });
    }

    /** Replaces code with a number, because a period in code is not the end of a sentence. */
    private static readableText(markdown: string, code: string[]): string {
        return markdown
            .replace(/`([^`]*)`/g, (_, span: string) => `@@${code.push(span) - 1}@@`)
            .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
            .replace(/(\*\*|__|\*|_)(\S[^*_]*?)\1/g, "$2")
            .replace(/<\/?[a-z][^>]*>/g, "")
            .replace(/\s+/g, " ")
            .trim();
    }

    static describe(file: string): string | undefined {
        const blocks = Seo.markdownWithIncludes(file)
            .replace(/^---\n[\s\S]*?\n---\n/, "")
            .replace(/^```[\s\S]*?^```/gm, "")
            .replace(/^:::[\s\S]*?^:::/gm, "")
            .split(/\n\s*\n/)
            .map((block) => block.trim());

        for (const block of blocks) {
            if (!block || /^(#|\||<|>|-|\*|!|\d+\.)/.test(block) || block.includes("{{")) continue;

            const code: string[] = [];
            const text = Seo.readableText(block, code);
            const restore = (part: string) => part.replace(/@@(\d+)@@/g, (_, index: string) => code[Number(index)] ?? "").trim();

            const sentences = text.match(/.+?[.!?](?=\s|$)/g);
            if (!sentences) continue;

            let description = "";
            for (const sentence of sentences) {
                if (restore(description + sentence).length > Seo.MAX_DESCRIPTION_LENGTH) break;
                description += sentence;
            }

            return description
                ? restore(description)
                : `${restore(sentences[0] ?? "")
                      .slice(0, Seo.MAX_DESCRIPTION_LENGTH - Seo.ELLIPSIS.length)
                      .replace(/\s+\S*$/, "")}${Seo.ELLIPSIS}`;
        }

        return undefined;
    }

    static address(hostname: string, relativePath: string): string {
        const path = relativePath.replace(/(^|\/)index\.md$/, "$1").replace(/\.md$/, "");
        return `${hostname}/${path}`;
    }

    private static groupOf(sidebar: DefaultTheme.SidebarItem[], path: string): { name: string; link: string } | undefined {
        const group = sidebar.find((candidate) => candidate.items?.some((item) => item.link === path));
        const first = group?.items?.[0]?.link;

        return group?.text && first && first !== path ? { name: group.text, link: first } : undefined;
    }

    private static gated(page: PageData) {
        return Academy.LEVELS.slice(1).some((level) => page.relativePath.startsWith(`academy/${level.slug}/`));
    }

    static head(page: PageData, site: Site): HeadConfig[] {
        if (page.isNotFound) return [["meta", { name: "robots", content: "noindex" }]];

        const home = page.relativePath === "index.md";
        const url = Seo.address(site.hostname, page.relativePath);
        const title = home ? `${site.name} | ${page.frontmatter.titleTemplate}` : `${page.title} | ${site.name}`;
        const description = page.description || site.description;
        const image = `${site.hostname}/og.png`;
        const modified = page.lastUpdated ? new Date(page.lastUpdated).toISOString() : undefined;
        const group = Seo.groupOf(site.sidebar, url.slice(site.hostname.length));

        const website = {
            "@type": "WebSite",
            "@id": `${site.hostname}/#website`,
            name: site.name,
            url: `${site.hostname}/`,
            description: site.description,
            inLanguage: "en",
        };

        const graph = home
            ? [
                  website,
                  {
                      "@type": "SoftwareSourceCode",
                      name: site.name,
                      description: site.description,
                      url: `${site.hostname}/`,
                      codeRepository: site.repository,
                      programmingLanguage: "TypeScript",
                      version: site.version,
                      license: site.license,
                  },
              ]
            : [
                  website,
                  {
                      "@type": "TechArticle",
                      headline: page.title,
                      description,
                      url,
                      inLanguage: "en",
                      isPartOf: { "@id": `${site.hostname}/#website` },
                      ...(modified ? { dateModified: modified } : {}),
                      ...(Seo.gated(page) ? Seo.HIDDEN_BEHIND_CHECK : {}),
                  },
                  {
                      "@type": "BreadcrumbList",
                      itemListElement: [
                          { name: site.name, item: `${site.hostname}/` },
                          ...(group ? [{ name: group.name, item: `${site.hostname}${group.link}` }] : []),
                          { name: page.title, item: url },
                      ].map((crumb, index) => ({ "@type": "ListItem", position: index + 1, ...crumb })),
                  },
              ];

        return [
            ["link", { rel: "canonical", href: url }],
            ["meta", { property: "og:type", content: home ? "website" : "article" }],
            ["meta", { property: "og:site_name", content: site.name }],
            ["meta", { property: "og:locale", content: "en_US" }],
            ["meta", { property: "og:title", content: title }],
            ["meta", { property: "og:description", content: description }],
            ["meta", { property: "og:url", content: url }],
            ["meta", { property: "og:image", content: image }],
            ["meta", { property: "og:image:width", content: "1200" }],
            ["meta", { property: "og:image:height", content: "630" }],
            [
                "meta",
                {
                    property: "og:image:alt",
                    content:
                        "The words Your network in files. A drawing shows a device file, its check, its plan, and the front of a MikroTik CCR2216.",
                },
            ],
            ...(modified ? [["meta", { property: "article:modified_time", content: modified }] as HeadConfig] : []),
            ["meta", { name: "twitter:card", content: "summary_large_image" }],
            ["meta", { name: "twitter:title", content: title }],
            ["meta", { name: "twitter:description", content: description }],
            ["meta", { name: "twitter:image", content: image }],
            ["script", { type: "application/ld+json" }, JSON.stringify({ "@context": "https://schema.org", "@graph": graph })],
        ];
    }
}
