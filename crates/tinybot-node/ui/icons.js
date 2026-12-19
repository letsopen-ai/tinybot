// Icon paths shared with packages/web/src/components/Icon.tsx. Small, local
// and dependency-free so the desktop window can stay plain HTML/CSS/JS.

const PATHS = {
  right: "M9 6l6 6-6 6",
  back: "M15 6l-6 6 6 6",
  x: "M6 6l12 12M18 6L6 18",
  plus: "M12 5v14M5 12h14",
  screen: "M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM12 18v3m-4 0h8",
  folder: "M2 7q0-2 2-2h5l2 2h9q2 0 2 2v9q0 2-2 2H4q-2 0-2-2zM2 10h20",
  cli: "M4 6l6 6-6 6m9 0h7",
  model: "M12 2l3 7 7 3-7 3-3 7-3-7-7-3 7-3zM4 2v4M2 4h4",
  settings:
    "M9.5 2h5l.8 2.4 2 .9 2.4-.2 2.2 4.1-1.8 2v2l1.8 2-2.3 4-2.6-.4-1.9 1-.6 2.2h-5l-.7-2.3-2-.9-2.5.3-2.2-4 1.7-2v-2.2l-1.7-2 2.2-4 2.5.4 2-.9zM8.5 12a3.5 3.5 0 1 0 7 0 3.5 3.5 0 1 0-7 0",
  stop: "M6 6h12v12H6z",
  play: "M7 4l12 8-12 8z",
  clock: "M2 12a10 10 0 1 0 20 0 10 10 0 0 0-20 0ZM12 7v5l3 2",
};

const FILLED = new Set(["stop", "play"]);

export function createIcon(doc, name, size = 18) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = doc.createElementNS(ns, "svg");
  svg.setAttribute("class", "ic");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", FILLED.has(name) ? "currentColor" : "none");
  svg.setAttribute("stroke", FILLED.has(name) ? "none" : "currentColor");
  svg.setAttribute("stroke-width", name === "stop" || name === "play" ? "0" : "1.9");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = doc.createElementNS(ns, "path");
  path.setAttribute("d", PATHS[name] || PATHS.clock);
  svg.appendChild(path);
  return svg;
}
