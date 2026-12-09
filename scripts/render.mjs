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
// Margin around each capture: tall enough for card shadows, almost none at the sides so the
// images line up with the README's text.
const PAD_Y = 24;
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

  for (const theme of ["light", "dark"]) {
    await send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: 900, deviceScaleFactor: 2, mobile: false });
    await send("Page.navigate", { url: `${SITE}/` });
    await sleep(3500); // fonts, photo and the pixel name intro
    await evaluate(`(() => {
      document.documentElement.dataset.theme = "${theme}";
      const style = document.createElement("style");
      style.textContent = "*, *::before, *::after { animation: none !important; transition: none !important; }"
        + " html, body, .shell, .main, .column { background: transparent !important; }"
        // Not clickable inside an image (the whole picture is one link), so not drawn: the résumé
        // button, the certificate links; plus the bio below the lead line, which the README has as text.
        + " .profile-resume, .bio p:not(:first-child), .profile-more { visibility: hidden !important; }"
        + " .cert-links, .nub-hint { display: none !important; }"
        + " .capture-hide { visibility: hidden !important; }";
      document.head.append(style);
    })()`);
    const height = await evaluate("document.documentElement.scrollHeight");
    await send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height, deviceScaleFactor: 2, mobile: false });
    await sleep(1200);

    // Regions, in page coordinates: the header (photo to lead line), each feature card, and the
    // Stack and Certifications sections. Each carries its visible text, for the fingerprint.
    const regions = await evaluate(`(() => {
      const box = (els) => {
        const rs = els.map((e) => e.getBoundingClientRect());
        const x = Math.min(...rs.map((r) => r.left)), y = Math.min(...rs.map((r) => r.top));
        return { x, y: y + scrollY, w: Math.max(...rs.map((r) => r.right)) - x, h: Math.max(...rs.map((r) => r.bottom)) - y };
      };
      const text = (els) => els.map((e) => e.innerText.trim()).join(" | ");
      const head = [document.querySelector(".profile-top"), document.querySelector(".bio p")];
      const out = [{ name: "header", text: text(head), ...box(head) }];
      document.querySelectorAll(".featured-stack > *").forEach((card) => {
        const href = card.getAttribute("href") ?? card.querySelector("a")?.getAttribute("href") ?? "";
        out.push({ name: "featured-" + href.split("/").filter(Boolean).pop(), href, text: text([card]), index: [...card.parentElement.children].indexOf(card), ...box([card]) });
      });
      for (const section of document.querySelectorAll(".column > .section")) {
        const label = section.querySelector(".section-head")?.textContent ?? "";
        const key = ["Stack", "Certifications"].find((k) => label.startsWith(k));
        if (key) out.push({ name: key.toLowerCase(), text: text([section]), ...box([section]) });
      }
      return out;
    })()`);

    // What the images show, minus the animated parts (the feature cards' moving backgrounds differ
    // on every capture): text and size per region, plus the site's stylesheet and image files, whose
    // names change with their content. The workflow commits new images only when this changes.
    if (theme === "light") {
      fingerprint.styles = await evaluate(`[...document.styleSheets].map((s) => s.href).filter(Boolean).map((h) => new URL(h).pathname).sort()`);
      fingerprint.images = await evaluate(`[...document.querySelectorAll(".hero img, .column img")].map((i) => new URL(i.currentSrc || i.src).pathname).sort()`);
    }
    for (const r of regions) fingerprint[`${r.name}-${theme}`] = { text: r.text, size: [Math.round(r.w), Math.round(r.h)] };

    for (const r of regions) {
      // A feature card sits 12px from the next one: hide its neighbours so the margin stays clean.
      await evaluate(`[...document.querySelectorAll(".featured-stack > *")].forEach((c, i) => c.classList.toggle("capture-hide", ${r.index ?? -1} >= 0 && i !== ${r.index ?? -1}))`);
      // Feature cards stack 12px apart on the site: a slim margin keeps them close in the README too.
      const padY = r.index >= 0 ? 6 : PAD_Y;
      const clip = { x: r.x - PAD_X, y: r.y - padY, width: r.w + PAD_X * 2, height: r.h + padY * 2, scale: 1 };
      const shot = await send("Page.captureScreenshot", { format: "png", clip, captureBeyondViewport: true });
      const file = path.join(OUT, `${r.name}-${theme}.png`);
      fs.writeFileSync(file, Buffer.from(shot.data, "base64"));
      shots.push(`${path.basename(file)}  ${Math.round(clip.width * 2)}x${Math.round(clip.height * 2)}${r.href ? "  " + r.href : ""}`);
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
