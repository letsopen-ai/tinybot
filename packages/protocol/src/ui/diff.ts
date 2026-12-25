export interface DiffLine {
  kind: "add" | "remove" | "same" | "meta";
  text: string;
}

/** Beyond this the before/after comparison just lists all removed, then added. */
const MAX_COMPARED_CELLS = 250_000;

function lines(text: string): string[] {
  const all = text.replace(/\r\n?/g, "\n").split("\n");
  if (all.at(-1) === "") all.pop();
  return all;
}

function fromPatch(patch: string): DiffLine[] {
  let inHunk = false;
  return lines(patch).map((line): DiffLine => {
    if (line.startsWith("@@")) {
      inHunk = true;
      return { kind: "meta", text: line };
    }
    if (line.startsWith("diff --git")) inHunk = false;
    // File headers only come before a hunk; inside one, "--x" is a removed line.
    if (!inHunk && /^(diff |index |--- |\+\+\+ )/.test(line)) return { kind: "meta", text: line };
    if (line.startsWith("+")) return { kind: "add", text: line.slice(1) };
    if (line.startsWith("-")) return { kind: "remove", text: line.slice(1) };
    return { kind: "same", text: line.startsWith(" ") ? line.slice(1) : line };
  });
}

function compare(before: string[], after: string[]): DiffLine[] {
  const remove = (text: string): DiffLine => ({ kind: "remove", text });
  const add = (text: string): DiffLine => ({ kind: "add", text });
  if (before.length * after.length > MAX_COMPARED_CELLS) {
    return [...before.map(remove), ...after.map(add)];
  }
  // Longest common subsequence, filled from the end so it can be walked forward.
  const width = after.length + 1;
  const table = new Uint32Array((before.length + 1) * width);
  for (let i = before.length - 1; i >= 0; i -= 1) {
    for (let j = after.length - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        before[i] === after[j]
          ? table[(i + 1) * width + j + 1]! + 1
          : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
    }
  }
  const result: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && before[i] === after[j]) {
      result.push({ kind: "same", text: before[i]! });
      i += 1;
      j += 1;
    } else if (
      i < before.length &&
      (j >= after.length || table[(i + 1) * width + j]! >= table[i * width + j + 1]!)
    ) {
      result.push(remove(before[i]!));
      i += 1;
    } else {
      result.push(add(after[j]!));
      j += 1;
    }
  }
  return result;
}

/** The lines a `Diff` element shows: its patch, else before compared to after. */
export function diffLines(props: {
  patch?: string | undefined;
  before?: string | undefined;
  after?: string | undefined;
}): DiffLine[] {
  if (props.patch) return fromPatch(props.patch);
  return compare(lines(props.before ?? ""), lines(props.after ?? ""));
}
