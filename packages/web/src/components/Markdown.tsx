import { type ReactNode } from "react";

/**
 * Small, safe Markdown renderer for assistant replies.
 * Raw HTML is always rendered as plain text (never dangerouslySetInnerHTML).
 * Supports paragraphs, headings, lists, links, inline/fenced code, emphasis,
 * blockquotes and simple GFM tables.
 */

function safeHref(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  if (/^(https?:|mailto:)/i.test(value)) return value;
  return null;
}

function renderInline(text: string, keyPrefix: string, links = true): ReactNode[] {
  const nodes: ReactNode[] = [];
  let index = 0;
  let key = 0;
  const pushText = (value: string) => {
    if (!value) return;
    const lines = value.split("\n");
    lines.forEach((line, lineIndex) => {
      if (lineIndex > 0) nodes.push(<br key={`${keyPrefix}-br-${key++}`} />);
      if (line) nodes.push(line);
    });
  };

  while (index < text.length) {
    const rest = text.slice(index);
    const codeMatch = /^`([^`\n]+)`/.exec(rest);
    if (codeMatch) {
      nodes.push(<code key={`${keyPrefix}-code-${key++}`}>{codeMatch[1]}</code>);
      index += codeMatch[0].length;
      continue;
    }
    const linkMatch = /^\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.exec(rest);
    if (linkMatch) {
      const label = linkMatch[1] ?? "";
      const href = links ? safeHref(linkMatch[2] ?? "") : null;
      if (href) {
        nodes.push(
          <a
            key={`${keyPrefix}-link-${key++}`}
            href={href}
            target="_blank"
            rel="noreferrer noopener"
          >
            {renderInline(label, `${keyPrefix}-l${key}`)}
          </a>,
        );
      } else {
        pushText(linkMatch[0]);
      }
      index += linkMatch[0].length;
      continue;
    }
    const boldMatch = /^(\*\*|__)([^]+?)\1/.exec(rest);
    if (boldMatch && boldMatch[2]) {
      nodes.push(
        <strong key={`${keyPrefix}-b-${key++}`}>
          {renderInline(boldMatch[2], `${keyPrefix}-b${key}`, links)}
        </strong>,
      );
      index += boldMatch[0].length;
      continue;
    }
    const italicMatch = /^(\*|_)([^*_\n]+)\1/.exec(rest);
    if (italicMatch && italicMatch[2]) {
      nodes.push(
        <em key={`${keyPrefix}-i-${key++}`}>
          {renderInline(italicMatch[2], `${keyPrefix}-i${key}`, links)}
        </em>,
      );
      index += italicMatch[0].length;
      continue;
    }
    const nextSpecial = /[`[*_\n]/.exec(rest);
    if (!nextSpecial || nextSpecial.index === 0) {
      pushText(rest[0] ?? "");
      index += 1;
    } else {
      const chunk = rest.slice(0, nextSpecial.index);
      pushText(chunk);
      index += chunk.length;
    }
  }
  return nodes;
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
  return trimmed.split("|").map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

/** Emphasis and inline code only, for short text inside a card. Never a link. */
export function InlineMarkdown({ text }: { text: string }) {
  return <>{renderInline(text, "inline", false)}</>;
}

/** `links={false}` shows link syntax as written, for text inside a card. */
export function Markdown({ text, links = true }: { text: string; links?: boolean }) {
  const inline = (value: string, key: string) => renderInline(value, key, links);
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let index = 0;
  let blockKey = 0;

  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (line.trim() === "") {
      index += 1;
      continue;
    }

    const fence = /^```(\w+)?\s*$/.exec(line.trim());
    if (fence) {
      const language = fence[1];
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length && lines[index]?.trim() !== "```") {
        codeLines.push(lines[index] ?? "");
        index += 1;
      }
      if (index < lines.length) index += 1;
      blocks.push(
        <pre key={`block-${blockKey++}`} className="mdCodeBlock">
          <code {...(language ? { "data-language": language } : {})}>
            {codeLines.join("\n")}
          </code>
        </pre>,
      );
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = Math.min(6, heading[1]?.length ?? 1);
      const content = heading[2] ?? "";
      const Tag = `h${level}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
      blocks.push(
        <Tag key={`block-${blockKey++}`} className="mdHeading">
          {inline(content, `h${blockKey}`)}
        </Tag>,
      );
      index += 1;
      continue;
    }

    if (line.includes("|") && index + 1 < lines.length && isTableSeparator(lines[index + 1] ?? "")) {
      const header = splitTableRow(line);
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length && (lines[index] ?? "").includes("|") && (lines[index] ?? "").trim() !== "") {
        rows.push(splitTableRow(lines[index] ?? ""));
        index += 1;
      }
      blocks.push(
        <div key={`block-${blockKey++}`} className="mdTableWrap">
          <table>
            <thead>
              <tr>
                {header.map((cell, cellIndex) => (
                  <th key={cellIndex}>{inline(cell, `th${blockKey}-${cellIndex}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {header.map((_, cellIndex) => (
                    <td key={cellIndex}>
                      {inline(row[cellIndex] ?? "", `td${blockKey}-${rowIndex}-${cellIndex}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    const unordered = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (unordered) {
      const items: string[] = [];
      while (index < lines.length) {
        const match = /^\s*[-*+]\s+(.*)$/.exec(lines[index] ?? "");
        if (!match) break;
        items.push(match[1] ?? "");
        index += 1;
      }
      blocks.push(
        <ul key={`block-${blockKey++}`} className="mdList">
          {items.map((item, itemIndex) => (
            <li key={itemIndex}>{inline(item, `ul${blockKey}-${itemIndex}`)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    const ordered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (ordered) {
      const items: string[] = [];
      while (index < lines.length) {
        const match = /^\s*\d+[.)]\s+(.*)$/.exec(lines[index] ?? "");
        if (!match) break;
        items.push(match[1] ?? "");
        index += 1;
      }
      blocks.push(
        <ol key={`block-${blockKey++}`} className="mdList">
          {items.map((item, itemIndex) => (
            <li key={itemIndex}>{inline(item, `ol${blockKey}-${itemIndex}`)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
      blocks.push(<hr key={`block-${blockKey++}`} className="mdRule" />);
      index += 1;
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (index < lines.length && /^\s*>\s?/.test(lines[index] ?? "")) {
        quoteLines.push((lines[index] ?? "").replace(/^\s*>\s?/, ""));
        index += 1;
      }
      blocks.push(
        <blockquote key={`block-${blockKey++}`} className="mdQuote">
          {inline(quoteLines.join("\n"), `q${blockKey}`)}
        </blockquote>,
      );
      continue;
    }

    const paragraphLines: string[] = [];
    while (index < lines.length) {
      const current = lines[index] ?? "";
      if (current.trim() === "") break;
      if (/^```/.test(current.trim())) break;
      if (/^(#{1,6})\s+/.test(current)) break;
      if (/^\s*[-*+]\s+/.test(current)) break;
      if (/^\s*\d+[.)]\s+/.test(current)) break;
      if (current.includes("|") && index + 1 < lines.length && isTableSeparator(lines[index + 1] ?? "")) break;
      paragraphLines.push(current);
      index += 1;
    }
    blocks.push(
      <p key={`block-${blockKey++}`} className="mdParagraph">
        {inline(paragraphLines.join("\n"), `p${blockKey}`)}
      </p>,
    );
  }

  return <div className="markdown">{blocks}</div>;
}
