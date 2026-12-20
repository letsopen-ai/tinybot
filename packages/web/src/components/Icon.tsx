const paths = {
  down: "M6 9l6 6 6-6",
  right: "M9 6l6 6-6 6",
  back: "M15 6l-6 6 6 6",
  x: "M6 6l12 12M18 6L6 18",
  plus: "M12 5v14M5 12h14",
  up: "M12 20V4m-7 7 7-7 7 7",
  check: "M4 12l5 5L20 6",
  lock: "M6 10h12q2 0 2 2v7q0 2-2 2H6q-2 0-2-2v-7q0-2 2-2Zm1 0V7a5 5 0 0 1 10 0v3M12 14v3",
  sun: "M12 1v2m0 18v2M1 12h2m18 0h2M4 4l1.7 1.7M18.3 18.3 20 20M4 20l1.7-1.7M18.3 5.7 20 4M5 12a7 7 0 1 0 14 0 7 7 0 1 0-14 0ZM10 11v.6M14 11v.6M10.5 14q1.5 1.4 3 0",
  cube: "M12 2l9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5v5",
  chat: "M21.6 11.6A9.6 9.6 0 0 1 8.4 20.5L3 22l1.4-5A9.6 9.6 0 1 1 21.6 11.6ZM8 10h8m-8 4h5",
  screen: "M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM12 18v3m-4 0h8",
  laptop: "M4 17V6q0-2 2-2h12q2 0 2 2v11M1 17h22l-2 3H3z",
  folder: "M2 7q0-2 2-2h5l2 2h9q2 0 2 2v9q0 2-2 2H4q-2 0-2-2zM2 10h20",
  cli: "M4 6l6 6-6 6m9 0h7",
  commands: "M9 9H6a3 3 0 1 1 3-3v12a3 3 0 1 1-3-3h12a3 3 0 1 1-3 3V6a3 3 0 1 1 3 3z",
  memory: "M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16l-6-4z",
  pin: "M9 3h6M10 3v6l-4 5h12l-4-5V3M12 14v7",
  note: "M5 3h14a2 2 0 0 1 2 2v10l-6 6H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM15 21v-6h6M8 8h8m-8 4h4",
  model: "M12 2l3 7 7 3-7 3-3 7-3-7-7-3 7-3zM4 2v4M2 4h4",
  settings: "M9.5 2h5l.8 2.4 2 .9 2.4-.2 2.2 4.1-1.8 2v2l1.8 2-2.3 4-2.6-.4-1.9 1-.6 2.2h-5l-.7-2.3-2-.9-2.5.3-2.2-4 1.7-2v-2.2l-1.7-2 2.2-4 2.5.4 2-.9zM8.5 12a3.5 3.5 0 1 0 7 0 3.5 3.5 0 1 0-7 0",
  theme: "M12 2a10 10 0 1 0 0 20c5 0-2-7 6-7q4 0 4-4c0-5-5-9-10-9ZM7 10v.5M11 7v.5M16 8v.5",
  edit: "M4 16 16 4q2-2 4 0t0 4L8 20l-5 1zM14 6l4 4",
  plane: "M2 10l3 1 6-2-5-7h3l8 6 4-.4q3 0 1 2.5L16 13l-4 9H9l1-8-5 1z",
  pause: "M8 6v12M16 6v12",
  stop: "M6 6h12v12H6z",
  play: "M7 4l12 8-12 8z",
  link: "M9 15l6-6m-4-2 2-2a5 5 0 0 1 7 7l-3 3m-4 2-2 2a5 5 0 0 1-7-7l3-3",
  more: "M5 12h.1m6.9 0h.1m6.9 0h.1",
  clock: "M2 12a10 10 0 1 0 20 0 10 10 0 0 0-20 0ZM12 7v5l3 2",
  bell: "M6 9a6 6 0 0 1 12 0c0 7 3 7 3 8H3c0-1 3-1 3-8ZM10 21h4",
} as const;

export type IconName = keyof typeof paths;

const filled = new Set<IconName>(["play", "stop", "plane"]);
const heavy = new Set<IconName>(["pause", "more"]);

export function Icon({
  name,
  size = 19,
  className,
}: {
  name: IconName;
  size?: number;
  className?: string;
}) {
  const strokeWidth = heavy.has(name) ? 3.6 : name === "sun" ? 1.55 : 1.9;
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled.has(name) ? "currentColor" : "none"}
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={strokeWidth}
      className={className}
    >
      <path d={paths[name]} />
    </svg>
  );
}

export function TinyBotMark({ className, size = 56 }: { className?: string; size?: number }) {
  return (
    <svg
      viewBox="0 0 56 56"
      aria-hidden="true"
      width={size}
      height={size}
      className={className}
    >
      <rect width="56" height="56" rx="17" fill="var(--accent)" />
      <path d="M16 11v21" stroke="currentColor" strokeWidth="6.4" strokeLinecap="round" />
      <circle cx="28.5" cy="32" r="15.7" fill="currentColor" />
      <circle cx="28.5" cy="32" r="9.8" fill="white" />
      <circle cx="28.5" cy="32" r="4.6" fill="var(--accent)" />
    </svg>
  );
}
