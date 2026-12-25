import { DECK_PAGE_DEFAULT, DECK_PAGE_MAX } from "@tinybots/protocol";

/** Position after one row in a list ordered by (time, id), newest first. */
export interface DeckCursor {
  at: number;
  id: string;
}

export function encodeCursor(cursor: DeckCursor): string {
  return `${cursor.at}~${cursor.id}`;
}

/** Null for a missing or malformed cursor; callers answer 400 for the latter. */
export function decodeCursor(value: string | null | undefined): DeckCursor | null {
  const match = /^(\d{1,16})~(\S{1,300})$/.exec(value ?? "");
  return match ? { at: Number(match[1]), id: match[2]! } : null;
}

export function clampPageSize(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DECK_PAGE_DEFAULT;
  return Math.max(1, Math.min(DECK_PAGE_MAX, Math.floor(value)));
}

/** Splits a `limit + 1` read into one page and the cursor for the next one. */
export function pageOf<T>(
  rows: T[],
  limit: number,
  position: (row: T) => DeckCursor,
): { rows: T[]; nextCursor: string | null } {
  if (rows.length <= limit) return { rows, nextCursor: null };
  const page = rows.slice(0, limit);
  return { rows: page, nextCursor: encodeCursor(position(page[page.length - 1]!)) };
}
