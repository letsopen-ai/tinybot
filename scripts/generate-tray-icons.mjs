#!/usr/bin/env node
// Generate the tinybots menu-bar / system-tray mascot icons.
//
// The artwork is a hand-tuned vector silhouette of the Obsidian plush: short
// stubby floppy ears folded outward, soft cheek tufts, and half-lidded deadpan
// D-shaped eyes with both pupils slightly left (never cross-eyed). macOS gets a
// monochrome template image (alpha only), so the icon is recoloured
// automatically for light menu bars, dark menu bars, wallpaper tint and the
// pressed state. Windows and Linux get a solid obsidian version with a soft
// warm light rim and coloured state badge so it stays legible on both dark
// taskbars and light panels.
//
// Outputs (checked in):
//   crates/tinybots-node/icons/tray/svg/template-<state>.svg   44x44 master
//   crates/tinybots-node/icons/tray/svg/solid-<state>.svg      44x44 master
//   crates/tinybots-node/icons/tray/template-<state>-44.png    22pt @2x (macOS)
//   crates/tinybots-node/icons/tray/template-<state>-36.png    18pt @2x master
//   crates/tinybots-node/icons/tray/solid-<state>-32.png       16pt @2x (Windows/Linux)
//
// The 44px macOS asset is drawn by Tauri at 22pt (its menu-bar cap). The art
// itself is 36px tall inside that canvas, so it reads at the same 18pt visual
// weight as the system's own menu-bar extras, with retina-sharp edges.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, "..");
const CRATE_DIR = path.join(ROOT, "crates", "tinybots-node");
const OUT_DIR = path.join(CRATE_DIR, "icons", "tray");
const SVG_DIR = path.join(OUT_DIR, "svg");
const RENDERER = path.join(SCRIPT_DIR, "render-svg.swift");

// The Obsidian plush silhouette, hand-tuned on the 44px canvas. The whole
// group is scaled down slightly so the finished 44px macOS asset has an 18pt
// art box plus menu-bar padding.
const BODY = `
      <!-- rounded shaggy head -->
      <path d="M22 10.5 C28 10.5 33 12.5 35.8 16.0 C38.5 19.5 39.5 24.5 38.8 29.5 C38.1 34.5 35.5 37.8 31.5 39.3 C27.8 40.7 23.8 41.2 20.5 40.8 C16.5 40.4 12.8 38.8 10.0 35.8 C7.2 32.8 5.8 28.5 5.8 24.0 C5.8 19.0 7.8 14.5 11.0 12.0 C13.5 10.1 17.5 10.5 22 10.5 Z"/>
      <!-- soft fur lobes around the cheeks and chin -->
      <circle cx="10.5" cy="17.5" r="4.5"/>
      <circle cx="8.2" cy="24.5" r="5.0"/>
      <circle cx="9.2" cy="31.5" r="4.6"/>
      <circle cx="13.0" cy="35.0" r="4.5"/>
      <circle cx="18.5" cy="37.0" r="4.2"/>
      <circle cx="25.5" cy="37.0" r="4.2"/>
      <circle cx="31.0" cy="35.0" r="4.5"/>
      <circle cx="34.8" cy="31.5" r="4.6"/>
      <circle cx="35.8" cy="24.5" r="5.0"/>
      <circle cx="33.5" cy="17.5" r="4.5"/>
      <!-- stubby floppy left ear (short, rounded, folded outward) -->
      <path d="M12.5 14.8 C10.0 14.6 7.2 13.6 5.4 12.0 C3.9 10.6 3.2 8.9 4.0 7.8 C4.8 6.7 6.7 6.8 8.2 7.8 C10.1 9.0 12.7 10.2 15.2 11.2 C17.0 12.0 17.8 13.7 16.8 14.8 C15.6 15.9 13.8 15.7 12.5 14.8 Z"/>
      <!-- stubby floppy right ear (short, rounded, folded outward) -->
      <path d="M31.5 14.8 C34.0 14.6 36.8 13.6 38.6 12.0 C40.1 10.6 40.8 8.9 40.0 7.8 C39.2 6.7 37.3 6.8 35.8 7.8 C33.9 9.0 31.3 10.2 28.8 11.2 C27.0 12.0 26.2 13.7 27.2 14.8 C28.4 15.9 30.2 15.7 31.5 14.8 Z"/>
      <!-- low centre fur tuft -->
      <path d="M18.8 10.8 C19.2 9.6 20.2 8.8 21.0 8.4 C21.8 8.0 22.8 8.2 23.4 9.0 C24.0 9.8 24.2 10.4 24.4 10.8 C22.6 11.1 20.6 11.1 18.8 10.8 Z"/>
      <!-- broad side tufts -->
      <path d="M8.0 20.0 C6.1 20.9 4.4 21.2 3.5 20.4 C2.7 19.6 3.5 18.2 4.6 18.4 C5.8 18.6 7.0 19.1 7.8 19.5 Z"/>
      <path d="M7.4 28.8 C5.6 29.8 4.0 30.3 3.1 29.5 C2.3 28.7 3.1 27.3 4.2 27.5 C5.4 27.7 6.5 28.3 7.3 28.7 Z"/>
      <path d="M36.0 20.0 C37.9 20.9 39.6 21.2 40.5 20.4 C41.3 19.6 40.5 18.2 39.4 18.4 C38.2 18.6 37.0 19.1 36.2 19.5 Z"/>
      <path d="M36.6 28.8 C38.4 29.8 40.0 30.3 40.9 29.5 C41.7 28.7 40.9 27.3 39.8 27.5 C38.6 27.7 37.5 28.3 36.7 28.7 Z"/>
`.trim();

// Badge geometry. Same position and silhouette across template and solid
// variants so the state language stays coherent on every platform.
const BADGE_CENTER = 35;
const BADGE_RADIUS = 4.2;
const GAP_RADIUS = 5.8;
const SPARKLE =
  "M35 29.8 L36.4 33.6 L40.2 35 L36.4 36.4 L35 40.2 L33.6 36.4 L29.8 35 L33.6 33.6 Z";

const STATES = [
  {
    key: "not_paired",
    file: "not-paired",
    templateGlyph: `<path fill-rule="evenodd" d="M35 30.8 A4.2 4.2 0 1 0 35 39.2 A4.2 4.2 0 1 0 35 30.8 Z M35 33.1 A1.9 1.9 0 1 1 35 36.9 A1.9 1.9 0 1 1 35 33.1 Z"/>`,
    templateGlyphMask: "",
    solidBadge: `
  <circle cx="35" cy="35" r="5.4" fill="#18171C"/>
  <path fill-rule="evenodd" d="M35 30.8 A4.2 4.2 0 1 0 35 39.2 A4.2 4.2 0 1 0 35 30.8 Z M35 33.1 A1.9 1.9 0 1 1 35 36.9 A1.9 1.9 0 1 1 35 33.1 Z" fill="#9AA3AF"/>`,
  },
  {
    key: "offline",
    file: "offline",
    templateGlyph: `<circle cx="35" cy="35" r="4.2" mask="url(#badgeGlyph)"/>`,
    templateGlyphMask: `
    <mask id="badgeGlyph" maskUnits="userSpaceOnUse" x="0" y="0" width="44" height="44">
      <rect width="44" height="44" fill="#fff"/>
      <rect x="32.4" y="34.2" width="5.2" height="1.6" rx="0.8" fill="#000"/>
    </mask>`,
    solidBadge: `
  <circle cx="35" cy="35" r="5.4" fill="#18171C"/>
  <circle cx="35" cy="35" r="4.2" fill="#8A93A0"/>
  <rect x="32.4" y="34.2" width="5.2" height="1.6" rx="0.8" fill="#FFFDF8"/>`,
  },
  {
    key: "online",
    file: "online",
    templateGlyph: `<circle cx="35" cy="35" r="4.2"/>`,
    templateGlyphMask: "",
    solidBadge: `
  <circle cx="35" cy="35" r="5.4" fill="#18171C"/>
  <circle cx="35" cy="35" r="4.2" fill="#17A673"/>`,
  },
  {
    key: "working",
    file: "working",
    templateGlyph: `<path d="${SPARKLE}"/>`,
    templateGlyphMask: "",
    solidBadge: `
  <path d="${SPARKLE}" fill="#F6A35D" stroke="#18171C" stroke-width="1.0" stroke-linejoin="round"/>`,
  },
  {
    key: "paused",
    file: "paused",
    templateGlyph: `<circle cx="35" cy="35" r="4.2" mask="url(#badgeGlyph)"/>`,
    templateGlyphMask: `
    <mask id="badgeGlyph" maskUnits="userSpaceOnUse" x="0" y="0" width="44" height="44">
      <rect width="44" height="44" fill="#fff"/>
      <rect x="32.9" y="32.5" width="1.4" height="5.0" rx="0.7" fill="#000"/>
      <rect x="35.7" y="32.5" width="1.4" height="5.0" rx="0.7" fill="#000"/>
    </mask>`,
    solidBadge: `
  <circle cx="35" cy="35" r="5.4" fill="#18171C"/>
  <circle cx="35" cy="35" r="4.2" fill="#E8BE47"/>
  <rect x="32.9" y="32.5" width="1.4" height="5.0" rx="0.7" fill="#FFFDF8"/>
  <rect x="35.7" y="32.5" width="1.4" height="5.0" rx="0.7" fill="#FFFDF8"/>`,
  },
];

const EYES_MASK = `
    <mask id="eyes" maskUnits="userSpaceOnUse" x="0" y="0" width="44" height="44">
      <rect width="44" height="44" fill="#fff"/>
      <circle cx="15.5" cy="24.2" r="5.4" fill="#000"/>
      <circle cx="28.5" cy="24.2" r="5.4" fill="#000"/>
      <!-- upper eyelids: cut the top ~40% of both eyes for the deadpan look -->
      <rect x="9.7" y="17.0" width="11.6" height="6.1" fill="#fff"/>
      <rect x="22.7" y="17.0" width="11.6" height="6.1" fill="#fff"/>
      <!-- pupils: both centred/slightly left, never cross-eyed -->
      <circle cx="15.2" cy="26.1" r="1.9" fill="#fff"/>
      <circle cx="28.2" cy="26.1" r="1.9" fill="#fff"/>
    </mask>`;

const BADGE_GAP_MASK = `
    <mask id="badgeGap" maskUnits="userSpaceOnUse" x="0" y="0" width="44" height="44">
      <rect width="44" height="44" fill="#fff"/>
      <circle cx="${BADGE_CENTER}" cy="${BADGE_CENTER}" r="${GAP_RADIUS}" fill="#000"/>
    </mask>`;

function templateSvg(state) {
  const badge = state.templateGlyph.includes("mask=")
    ? `<circle cx="${BADGE_CENTER}" cy="${BADGE_CENTER}" r="${BADGE_RADIUS}" fill="#111" mask="url(#badgeGlyph)"/>`
    : state.templateGlyph.replace(
        /^<path /,
        '<path fill="#111" ',
      ).replace(
        /^<circle /,
        '<circle fill="#111" ',
      );
  return `<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44" viewBox="0 0 44 44">
  <defs>${EYES_MASK}${BADGE_GAP_MASK}${state.templateGlyphMask}
  </defs>
  <g mask="url(#badgeGap)">
    <g transform="translate(22 22) scale(0.95) translate(-21.5 -24.2)">
      <g fill="#111" mask="url(#eyes)">
${BODY}
      </g>
    </g>
  </g>
  ${badge}
</svg>
`;
}

function solidSvg(state) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44" viewBox="0 0 44 44">
  <g transform="translate(22 22) scale(0.95) translate(-21.5 -24.2)">
    <!-- light rim, then the obsidian fill, keeps the plush readable on dark panels -->
    <g fill="#F4F2EE" fill-opacity="0.9" stroke="#F4F2EE" stroke-opacity="0.9" stroke-width="2.0" stroke-linejoin="round">
${BODY}
    </g>
    <g fill="#18171C">
${BODY}
    </g>
    <circle cx="15.5" cy="24.2" r="5.4" fill="#F7F5F1"/>
    <circle cx="28.5" cy="24.2" r="5.4" fill="#F7F5F1"/>
    <rect x="9.7" y="17.0" width="11.6" height="6.1" fill="#18171C"/>
    <rect x="22.7" y="17.0" width="11.6" height="6.1" fill="#18171C"/>
    <circle cx="15.2" cy="26.1" r="1.9" fill="#18171C"/>
    <circle cx="28.2" cy="26.1" r="1.9" fill="#18171C"/>
  </g>
${state.solidBadge}
</svg>
`;
}

function pngSize(file) {
  const bytes = fs.readFileSync(file);
  const signature = "89504e470d0a1a0a";
  if (bytes.subarray(0, 8).toString("hex") !== signature) {
    throw new Error(`${path.basename(file)} is not a PNG`);
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const bitDepth = bytes[24];
  const colorType = bytes[25];
  return { width, height, bitDepth, colorType };
}

function render(renderer, svg, png, pixels, width, height, viewBox) {
  const tempSvg = path.join(path.dirname(png), `.${path.basename(png, ".png")}.svg`);
  fs.writeFileSync(
    tempSvg,
    svg
      .replace('width="44" height="44"', `width="${width}" height="${height}"`)
      .replace('viewBox="0 0 44 44"', `viewBox="${viewBox}"`),
  );
  execFileSync(renderer, [tempSvg, png, String(pixels)], { stdio: "inherit" });
  fs.rmSync(tempSvg, { force: true });
  const size = pngSize(png);
  if (size.width !== pixels || size.height !== pixels) {
    throw new Error(`${path.basename(png)} is ${size.width}x${size.height}, expected ${pixels}x${pixels}`);
  }
  if (size.bitDepth !== 8 || (size.colorType !== 6 && size.colorType !== 4)) {
    throw new Error(`${path.basename(png)} is not an 8-bit RGBA image`);
  }
}

function main() {
  if (process.platform !== "darwin") {
    throw new Error(
      "tray icon generation uses macOS AppKit + Swift. Run `pnpm run icons:tray` on macOS; " +
        "the generated PNGs are checked in so CI and normal builds never need this script.",
    );
  }
  fs.mkdirSync(SVG_DIR, { recursive: true });
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tinybots-tray-"));
  const renderer = path.join(tempDir, "render-svg");
  try {
    execFileSync("swiftc", ["-O", RENDERER, "-o", renderer], { stdio: "inherit" });
    for (const state of STATES) {
      const template = templateSvg(state);
      const solid = solidSvg(state);
      fs.writeFileSync(path.join(SVG_DIR, `template-${state.file}.svg`), template);
      fs.writeFileSync(path.join(SVG_DIR, `solid-${state.file}.svg`), solid);

      // macOS: 44px is displayed at 22pt and holds an 18pt art box.
      render(renderer, template, path.join(OUT_DIR, `template-${state.file}-44.png`), 44, 44, 44, "0 0 44 44");
      // 18pt @2x master for scale-aware tray APIs; cropped tight around the art.
      render(renderer, template, path.join(OUT_DIR, `template-${state.file}-36.png`), 36, 36, 36, "3 3 38 38");
      // Windows/Linux: 32px (16pt @2x) with the light rim fully inside the canvas.
      render(renderer, solid, path.join(OUT_DIR, `solid-${state.file}-32.png`), 32, 32, 32, "2.2 2.2 39.6 39.6");

      console.log(`generated ${state.file} (template + solid)`);
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

try {
  main();
} catch (error) {
  console.error(`tray icon generation failed: ${error.message}`);
  process.exitCode = 1;
}
