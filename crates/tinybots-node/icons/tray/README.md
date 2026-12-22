# tinybots menu-bar / tray icons

These are the Obsidian plush icons used by the desktop node's menu-bar extra
(macOS) and system tray (Windows/Linux). The silhouette keeps the mascot's
short, stubby, rounded ears folded slightly outward, soft cheek tufts, and
half-lidded deadpan D-shaped eyes with both pupils slightly left (never
cross-eyed). They replace the old procedural coloured-dot icons that used to
live in `src/tray.rs`.

The source of truth is [`scripts/generate-tray-icons.mjs`](../../../../scripts/generate-tray-icons.mjs).
It contains the hand-tuned vector silhouette and writes both the SVG masters in
`svg/` and the checked-in PNGs. Do not hand-edit the generated files; edit the
generator and run:

```sh
pnpm run icons:tray
```

The generator uses macOS AppKit through `scripts/render-svg.swift`, so run it on
a Mac with Xcode command line tools. Normal builds and CI never run it: they
compile the checked-in PNGs into `tinybots-node` with `include_bytes!`.

## Sizes and template behaviour

| File | Size | Used by |
| --- | --- | --- |
| `template-<state>-44.png` | 44 px (22 pt @2x) | macOS menu bar, art box is 18 pt |
| `template-<state>-36.png` | 36 px (18 pt @2x) | scale-aware tray APIs / future use |
| `solid-<state>-32.png` | 32 px (16 pt @2x) | Windows and Linux tray |

macOS gets a **template image**: AppKit uses only the alpha channel, so the
plush is recoloured automatically for light menu bars, dark menu bars,
wallpaper tint and pressed/active states. The half-lidded eyes and state badge
are crisp negative space; the pupils stay opaque islands so the deadpan face
reads in either appearance. Tauri 2.13 sets this with `TrayIconBuilder::icon_templated` /
`TrayIcon::set_icon_templated` (the replacement for the deprecated
`icon_as_template(true)`); `set_icon` must not be used for state swaps because
it clears the template flag.

Windows/Linux cannot use template images, so the solid variants keep the
obsidian plush with a soft warm light rim, white half-lidded eyes and a coloured
state badge. They stay readable on both dark taskbars and light panels.

## State badges

| State | Badge |
| --- | --- |
| Not paired | hollow ring |
| Offline | filled dot with a minus |
| Online | filled dot |
| Working | four-point sparkle |
| Paused | filled dot with two pause bars |

The shapes are shared between the macOS negative-space template and the
Windows/Linux coloured badge, so the five states stay coherent across
platforms. Colours match the old tray states: green online, orange working,
amber paused, grey offline/not paired.
