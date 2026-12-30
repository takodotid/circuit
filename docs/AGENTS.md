# Docs

VitePress makes this website: `bun run docs:dev` and `bun run docs:build`. `DESIGN.md` has the design, and `docs/.vitepress/theme/` has the theme.

- Each topic has one page. Other pages link to it, and do not give its data again.
- Each code sample runs with the code of the repo. Include a full project file from `examples/`, because a test checks it.
- `test/docs.test.ts` checks the types of each `ts` block. The first line of the block tells the position of the code, such as `// edge-01.ts, in routing.bgp` or `// circuit.ts`. Without that line, the code is at the top level of a device.
- The installers are `docs/public/install` and `docs/public/install.ps1`. The website supplies them at circuit.tako.id.
- Some readers of the Studio pages do not read TypeScript (NOC, service desk, managers). The readers of the Academy do not know networks.
- The names are Circuit, Circuit Studio, and Circuit Academy.
- Tako is the only production user. Do not write a quotation, a benchmark, or a number of users that is not real. Do not tell the reader that Circuit has a function that it does not have.
