import { renderToStaticMarkup } from "react-dom/server";
import { parseReplyText } from "@tinybots/protocol";
import { ReplyContent } from "@/components/ReplyContent";
import { AppStoreContext } from "@/lib/AppContext";
import { createAppStore } from "@/lib/store";

export interface PipelineResult {
  valid: boolean;
  fenceCount: number;
  errors: string[];
  repaired: boolean;
  componentTypes: string[];
  listItemCounts: number[];
  allowedMessages: string[];
  renderedContent: boolean;
  renderedFallback: boolean;
  hasRawSpec: boolean;
  html: string;
  /** Totals over every block of the reply, not only the first card. */
  cardCount: number;
  brokenCount: number;
  allComponentTypes: string[];
  /** ActionButtons that are not "subtle". */
  primaryButtons: number;
  prose: string;
}

/**
 * Run one model reply through the real protocol parser, strict catalog
 * validation/repair and the real React ReplyContent renderer (server-side
 * markup via the same component tree the browser uses).
 */
export function evaluateReplyPipeline(replyText: string): PipelineResult {
  const parsed = parseReplyText(replyText);
  const store = createAppStore();
  try {
    const html = renderToStaticMarkup(
      <AppStoreContext.Provider value={store}>
        <ReplyContent
          payload={parsed.valid ? parsed.spec : undefined}
          prose={parsed.text}
          fallback={
            !parsed.valid && parsed.rawSpec !== undefined
              ? { raw: parsed.rawSpec, reason: parsed.errors[0] }
              : undefined
          }
        />
      </AppStoreContext.Provider>,
    );
    const componentTypes = parsed.spec
      ? Object.values(parsed.spec.elements).map((element) => element.type)
      : [];
    const listItemCounts = parsed.spec
      ? Object.values(parsed.spec.elements)
          .filter((element) => element.type === "List")
          .map((element) =>
            Array.isArray((element.props as { items?: unknown }).items)
              ? ((element.props as { items: unknown[] }).items.length)
              : 0,
          )
      : [];
    const cards = parsed.blocks.flatMap((block) => (block.type === "ui" ? [block.spec] : []));
    const elements = cards.flatMap((spec) => Object.values(spec.elements));
    return {
      cardCount: cards.length,
      brokenCount: parsed.blocks.filter((block) => block.type === "broken").length,
      allComponentTypes: elements.map((element) => element.type),
      primaryButtons: elements.filter(
        (element) =>
          element.type === "ActionButton" &&
          (element.props as { variant?: unknown }).variant !== "subtle",
      ).length,
      prose: parsed.text,
      valid: parsed.valid,
      fenceCount: parsed.fenceCount,
      errors: parsed.errors,
      repaired: parsed.repaired === true,
      componentTypes,
      listItemCounts,
      allowedMessages: parsed.allowedMessages ? [...parsed.allowedMessages] : [],
      renderedContent: html.includes('class="replyContent"'),
      renderedFallback: html.includes('class="replyFallback"'),
      hasRawSpec: parsed.rawSpec !== undefined,
      html,
    };
  } finally {
    store.destroy();
  }
}
