import { defineCatalog, type Spec } from "@json-render/core";
import { defineRegistry, schema } from "@json-render/react";
import { z } from "zod";

/**
 * Minimal presentational Vercel json-render catalog for interactive reply blocks.
 *
 * Kept strictly presentational in the scaffold; interactive actions and Bot DO
 * validation will be wired in later phases per design addendum 2026-12-16.
 */
export const tinybotReplyCatalog = defineCatalog(schema, {
  components: {
    ReplyCard: {
      props: z.object({
        title: z.string(),
        summary: z.string(),
        badge: z.string().optional(),
      }),
      description: "A Card Studio summary block rendered inside a bot reply.",
    },
  },
  actions: {},
});

export const { registry: tinybotReplyRegistry } = defineRegistry(tinybotReplyCatalog, {
  components: {
    ReplyCard: ({ props }) => (
      <div className="rounded-2xl border border-[var(--line)] bg-[var(--frost)] px-4 py-3 text-left">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-bold text-[var(--ink)]">{props.title}</span>
          {props.badge ? (
            <span className="rounded-full bg-[var(--tint)] px-2.5 py-0.5 text-xs font-bold text-[var(--ink)]">
              {props.badge}
            </span>
          ) : null}
        </div>
        <p className="mt-1 text-xs leading-relaxed text-[var(--tiny-grey)]">{props.summary}</p>
      </div>
    ),
  },
});

export const SAMPLE_REPLY_SPEC: Spec = {
  root: "welcome-card",
  elements: {
    "welcome-card": {
      type: "ReplyCard",
      props: {
        title: "Interactive replies ready",
        summary: "Rendered with Vercel json-render inside the Card Studio PWA shell.",
        badge: "json-render",
      },
      children: [],
    },
  },
};
