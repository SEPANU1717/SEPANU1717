// Renders the README images from the live portfolio, so the profile matches the site exactly:
// same fonts, colours and components. Each image comes in a light and a dark version (GitHub picks
// one per the visitor's theme) at 2x for sharp screens, on a transparent background.
//
// Usage: node scripts/render.mjs [siteUrl]        (default https://markmnl.dev; needs Google Chrome)
// Rerun after the site changes, then commit assets/.

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SITE = (process.argv[2] ?? "https://markmnl.dev").replace(/\/$/, "");
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "assets");
const CHROME = process.env.CHROME ?? {
  win32: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  darwin: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
}[process.platform] ?? "google-chrome";
const PORT = 9399;
const WIDTH = 1440; // desktop layout: the site's content column is 720px wide
// Margin around each capture: just enough for card shadows, almost none at the sides so the
// images line up with the README's text.
const PAD_Y = 10;
const PAD_X = 2;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "readme-render-"));
// GitHub's Ubuntu 24.04 runners block Chrome's sandbox (AppArmor), so CI runs without it.
const flags = ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profileDir}`, ...(process.env.CI ? ["--no-sandbox"] : [])];
const chrome = spawn(CHROME, [...flags, "about:blank"]);

try {
  let targets;
  // Chrome can take a while to start on a cold CI machine: wait up to 30s.
  for (let i = 0; i < 150 && !targets; i++) {
    try { targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); } catch { await sleep(200); }
  }
  if (!targets) throw new Error(`Chrome did not start (tried ${CHROME}); set CHROME to its path.`);
  const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r));
  let seq = 0;
  const pending = new Map();
  ws.addEventListener("message", (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pending.has(d.id)) { pending.get(d.id)(d.result ?? d.error); pending.delete(d.id); }
  });
  const send = (method, params = {}) => new Promise((r) => { const i = ++seq; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const evaluate = (expression) => send("Runtime.evaluate", { expression, returnByValue: true }).then((r) => r.result?.value);

  // No mascot hint bubble; no scroll or hover motion; transparent page so only the components show.
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `try { localStorage.setItem("nub-poked", "1"); } catch {}` });
  await send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });
  fs.mkdirSync(OUT, { recursive: true });
  const shots = [];
  const fingerprint = {};

  // Same logo colour as on hover on the site (a README can't hover): brand colour, or the gradient
  // of a multicolour mark; logos whose brand is black keep the text colour.
  const BRAND_LOGOS = ".tool-card .pixel { --pixel-color: var(--brand-fill, light-dark(oklch(from var(--brand, var(--ink)) min(l, 0.7) c h), oklch(from var(--brand, var(--ink)) max(l, 0.62) c h))); }";

  // Opens a page in a theme, freezes motion, makes the page transparent and sizes the viewport to it.
  async function load(pathname, theme, css = "", width = WIDTH) {
    await send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 2, mobile: false });
    await send("Page.navigate", { url: `${SITE}${pathname}` });
    await sleep(3500); // fonts, images and intro effects
    await evaluate(`(() => {
      document.documentElement.dataset.theme = "${theme}";
      const style = document.createElement("style");
      style.textContent = ${JSON.stringify(
        "*, *::before, *::after { animation: none !important; transition: none !important; }"
        + " html, body, .shell, .main, .column { background: transparent !important; }"
        + " .nub-hint { display: none !important; } .capture-hide { visibility: hidden !important; }"
        // No scrollbar: one appearing mid-capture would shift the centred column sideways.
        + " html { scrollbar-width: none; } ::-webkit-scrollbar { display: none; }",
      )} + ${JSON.stringify(css)};
      document.head.append(style);
    })()`);
    const height = await evaluate("document.documentElement.scrollHeight");
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false });
    await sleep(1200);
  }

  // Region helpers, evaluated in the page: bounding box in page coordinates, and visible text.
  const HELPERS = `
    const box = (els) => {
      const rs = els.map((e) => e.getBoundingClientRect());
      const x = Math.min(...rs.map((r) => r.left)), y = Math.min(...rs.map((r) => r.top));
      return { x, y: y + scrollY, w: Math.max(...rs.map((r) => r.right)) - x, h: Math.max(...rs.map((r) => r.bottom)) - y };
    };
    const text = (els) => els.map((e) => e.innerText.trim()).join(" | ");`;

  // A README is about 830px wide on github.com: a 960px capture scales to roughly GitHub's text size.
  const COLUMN = " .column { max-width: 960px !important; }";

  const PAGES = [
    // Home: each feature card on a half-width column (desktop layout; the phone layout turns the
    // cards into a sideways scroller), so the two sit side by side in the README; both get the
    // taller one's height so their edges line up.
    { path: "/", css: " .column { max-width: 482px !important; }", regions: `(() => { ${HELPERS}
      const cards = [...document.querySelectorAll(".featured-stack > *")];
      const tallest = Math.max(...cards.map((c) => c.getBoundingClientRect().height));
      cards.forEach((c) => { c.style.minHeight = tallest + "px"; });
      return cards.map((card, index) => {
        const href = card.getAttribute("href") ?? card.querySelector("a")?.getAttribute("href") ?? "";
        return { name: "featured-" + href.split("/").filter(Boolean).pop(), href, index, text: text([card]), ...box([card]) };
      });
    })()` },
    // Stack page: one column, one row per category: its name on the left, its tools as small chips
    // (16px logo and name) wrapping on the right; the page title and footer are left out.
    { path: "/stack/", css: COLUMN
      + " .column { gap: 0 !important; }"
      + " .column > :not(.section) { display: none !important; }"
      + " .column > .section { display: grid !important; grid-template-columns: 150px 1fr; align-items: center; gap: 0 16px !important;"
      + " padding: 9px 0; border-top: 1px solid var(--line); }"
      + " .column > .section:last-of-type { border-bottom: 1px solid var(--line); }"
      + " .tool-grid { display: flex !important; flex-wrap: wrap; gap: 6px !important; padding: 0 !important; border: 0 !important; }"
      + " .tool-card { padding: 3px 10px 3px 3px !important; gap: 7px !important; font-size: 13px !important; border-radius: 9px !important; }"
      + " .tool-card .pixel-tile { width: 26px !important; height: 22px !important; border-radius: 7px !important; }"
      + " .tool-card .pixel-tile .pixel { width: 16px !important; height: 16px !important; }"
      + " .tool-card-art { display: none !important; } " + BRAND_LOGOS, regions: `(() => { ${HELPERS}
      const groups = [...document.querySelectorAll(".column > .section")];
      return [{ name: "stack", text: text(groups), ...box(groups) }];
    })()` },
  ];

  for (const theme of ["light", "dark"]) {
    for (const page of PAGES) {
      await load(page.path, theme, page.css, page.width);
      const regions = await evaluate(page.regions);

      // What the images show, minus the animated parts (the feature cards' moving backgrounds differ
      // on every capture): text and size per region, plus the site's stylesheet and image files,
      // whose names change with their content. The workflow commits new images only when this changes.
      if (theme === "light" && page.path === "/") {
        fingerprint.styles = await evaluate(`[...document.styleSheets].map((s) => s.href).filter(Boolean).map((h) => new URL(h).pathname).sort()`);
      }
      for (const r of regions) fingerprint[`${r.name}-${theme}`] = { text: r.text, size: [Math.round(r.w), Math.round(r.h)] };

      for (const r of regions) {
        // A feature card sits 12px from the next one: hide its neighbours.
        if (r.index !== undefined) {
          await evaluate(`[...document.querySelectorAll(".featured-stack > *")].forEach((c, i) => c.classList.toggle("capture-hide", i !== ${r.index}))`);
        }
        const padY = PAD_Y;
        const clip = { x: r.x - PAD_X, y: r.y - padY, width: r.w + PAD_X * 2, height: r.h + padY * 2, scale: 1 };
        const shot = await send("Page.captureScreenshot", { format: "png", clip, captureBeyondViewport: true });
        const file = path.join(OUT, `${r.name}-${theme}.png`);
        fs.writeFileSync(file, Buffer.from(shot.data, "base64"));
        shots.push(`${path.basename(file)}  ${Math.round(clip.width * 2)}x${Math.round(clip.height * 2)}${r.href ? "  " + r.href : ""}`);
      }
    }
  }
  fs.writeFileSync(path.join(OUT, "fingerprint.json"), JSON.stringify(fingerprint, null, 2) + "\n");
  console.log(shots.join("\n"));
  ws.close();
} finally {
  chrome.kill();
  await sleep(300);
  fs.rmSync(profileDir, { recursive: true, force: true });
}
