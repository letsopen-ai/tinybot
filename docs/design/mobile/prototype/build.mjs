import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const assetsDir = path.join(here, "assets");
const mime = {
  ".webp": "image/webp",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
};

function walk(dir, list = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, list);
    else list.push(full);
  }
  return list;
}

const assets = {};
for (const file of walk(assetsDir)) {
  const rel = path.relative(assetsDir, file).split(path.sep).join("/");
  const ext = path.extname(file);
  assets[rel] = `data:${mime[ext] ?? "application/octet-stream"};base64,${fs
    .readFileSync(file)
    .toString("base64")}`;
}

let html = fs.readFileSync(path.join(here, "src.html"), "utf8");
const appJs = fs.readFileSync(path.join(here, "app.js"), "utf8");
html = html.replace("/* __APP_JS__ */", () => appJs);
html = html.replace(/\/\*__ASSETS__\*\//g, () => JSON.stringify(assets));
html = html.replace(/\{\{A:([^}]+)\}\}/g, (_, rel) => {
  if (!assets[rel]) throw new Error(`Missing asset: ${rel}`);
  return assets[rel];
});

const out = path.join(here, "tinybots-mobile-prototype.html");
fs.writeFileSync(out, html);
console.log(`Built ${out} (${(html.length / 1024).toFixed(1)} KB, ${Object.keys(assets).length} assets)`);
