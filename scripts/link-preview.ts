import { join } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
    options: {
        site: { type: "string", default: "http://localhost:5173" },
        out: { type: "string", default: join(import.meta.dir, "..", "docs", "public", "og.png") },
    },
});

const SIZE = { width: 1200, height: 630 };

const LAYOUT = `
    * { animation: none !important; transition: none !important; }
    body { overflow: hidden; }
    .hero { position: fixed; z-index: 100; inset: 0; padding: 0 !important; }
    .hero::before {
        content: "Circuit"; position: absolute; top: 52px; left: 60px;
        font: 800 28px / 1 var(--circuit-font); font-stretch: 125%; text-transform: uppercase;
    }
    .hero .lead, .hero .start, .hero .changes, .hero .legend, .hero .callout { display: none; }
    .hero h1 { position: absolute; top: 104px; left: 56px; font-size: 112px; }
    .hero .view { position: absolute; top: 24px; left: 505px; width: 690px; }
    .hero .vendors { position: absolute; bottom: 44px; left: 60px; display: block; margin: 0; padding: 0; border: 0; }
    .hero .platforms-label { font-size: 15px; }
    .hero .logos { display: grid; grid-template-columns: repeat(3, auto); justify-content: start; justify-items: start; gap: 12px 26px; margin-top: 16px; }
    .hero .logo { height: calc(17px * var(--scale)); }
`;

await using view = new Bun.WebView({ ...SIZE, backend: "chrome" });
await view.navigate(values.site);
await view.cdp("Emulation.setDeviceMetricsOverride", { ...SIZE, deviceScaleFactor: 1, mobile: false });
await view.evaluate(`document.head.appendChild(document.createElement("style")).append(${JSON.stringify(LAYOUT)})`);
await view.evaluate("document.fonts.ready.then(() => new Promise((done) => setTimeout(done, 1000)))");
await Bun.write(values.out, await view.screenshot());
console.log(`The picture is in ${values.out}.`);
