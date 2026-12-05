// Render the LBcat store images from compose.html: node docs/reviews/chrome-store-shots/render.mjs
import path from "path";
import { fileURLToPath } from "url";
import { chromium } from "@playwright/test";

const dir = path.dirname(fileURLToPath(import.meta.url));
const OUT = {
  1: "lbcat-shot-1-agent-window.png",
  2: "lbcat-shot-2-tab-grant.png",
  3: "lbcat-shot-3-needs-human-note.png",
  4: "lbcat-shot-4-tab-cli-script-push.png",
  5: "lbcat-shot-5-userscript-manager.png",
  tile: "lbcat-promo-tile-440x280.png",
};

const browser = await chromium.launch();
for (const [shot, file] of Object.entries(OUT)) {
  const size = shot === "tile" ? { width: 440, height: 280 } : { width: 1280, height: 800 };
  const page = await browser.newPage({ viewport: size, deviceScaleFactor: 1 });
  await page.goto(`file://${dir}/compose.html?shot=${shot}`);
  await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode())));
  await page.screenshot({ path: path.join(dir, file) });
  await page.close();
  console.log(file);
}
await browser.close();
