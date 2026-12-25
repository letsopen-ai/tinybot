/**
 * Sandboxed artifacts: model-written HTML/JS pages and Mermaid diagrams that a
 * reply carries in their own ```artifact or ```mermaid fence. The content never
 * travels inside a message. See docs/artifacts.md.
 */
export type ArtifactKind = "html" | "mermaid";

/** Per-artifact cap, in UTF-8 bytes. */
export const MAX_ARTIFACT_BYTES = 128 * 1024;
export const MAX_ARTIFACT_TITLE_CHARS = 120;
/** Frame height bounds in CSS pixels, shared by the parser and the viewer. */
export const MIN_ARTIFACT_HEIGHT = 120;
export const MAX_ARTIFACT_HEIGHT = 1200;

export const DEFAULT_ARTIFACT_TITLES: Record<ArtifactKind, string> = {
  html: "Interactive page",
  mermaid: "Diagram",
};

/** One artifact found in a reply, ready to be stored beside its message. */
export interface ReplyArtifact {
  id: string;
  kind: ArtifactKind;
  title: string;
  content: string;
}

export function clampArtifactHeight(height: number): number {
  return Math.min(MAX_ARTIFACT_HEIGHT, Math.max(MIN_ARTIFACT_HEIGHT, Math.round(height)));
}

/** Drops control and invisible direction characters, so a title cannot disguise itself. */
function cleanTitle(value: string): string {
  return value
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_ARTIFACT_TITLE_CHARS)
    .trim();
}

/**
 * Kind of artifact a fence info string opens, or null. Only the exact tags
 * `artifact` and `mermaid` count: ```html stays an ordinary code example.
 */
export function artifactFenceKind(info: string): ArtifactKind | null {
  const tag = /^\s*(\S+)/.exec(info)?.[1]?.toLowerCase();
  if (tag === "artifact") return "html";
  if (tag === "mermaid") return "mermaid";
  return null;
}

/** Title and height written after the tag: ```artifact Tip calculator height=420 */
export function parseArtifactInfo(info: string): { title?: string; height?: number } {
  let rest = info.slice(0, 1000).replace(/^\s*\S+/, "");
  let height: number | undefined;
  rest = rest.replace(/(^|\s)height=(\d{1,5})(?=\s|$)/i, (_match, _space, digits: string) => {
    height = clampArtifactHeight(Number(digits));
    return " ";
  });
  const quoted = /^\s*title=(["'])(.*?)\1\s*$/i.exec(rest);
  const title = cleanTitle(quoted ? quoted[2]! : rest);
  return { ...(title ? { title } : {}), ...(height === undefined ? {} : { height }) };
}

/** Title from a first-line comment: `<!-- title: X -->` or `%% title: X`. */
function commentTitle(kind: ArtifactKind, content: string): string {
  const line = content.slice(0, 1000).split("\n", 1)[0] ?? "";
  const match =
    kind === "html"
      ? /^\s*<!--\s*title:(.*?)-->/i.exec(line)
      : /^\s*%%\s*title:(.*)$/i.exec(line);
  return cleanTitle(match?.[1] ?? "");
}

export type ArtifactParse =
  | { ok: true; kind: ArtifactKind; title: string; height?: number; content: string }
  | { ok: false; reason: string };

export function parseArtifactFence(info: string, body: string): ArtifactParse {
  const kind = artifactFenceKind(info);
  if (!kind) return { ok: false, reason: "This is not an artifact." };
  const content = body.trim();
  if (!content) return { ok: false, reason: "It was empty." };
  // A string is never shorter in UTF-8 bytes than in UTF-16 units.
  if (
    content.length > MAX_ARTIFACT_BYTES ||
    new TextEncoder().encode(content).length > MAX_ARTIFACT_BYTES
  ) {
    return { ok: false, reason: `It is larger than ${MAX_ARTIFACT_BYTES / 1024} KB.` };
  }
  const { title, height } = parseArtifactInfo(info);
  return {
    ok: true,
    kind,
    title: title || commentTitle(kind, content) || DEFAULT_ARTIFACT_TITLES[kind],
    ...(height === undefined ? {} : { height }),
    content,
  };
}
