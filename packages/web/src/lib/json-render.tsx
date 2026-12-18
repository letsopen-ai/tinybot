import { defineCatalog, type Spec } from "@json-render/core";
import { defineRegistry, schema } from "@json-render/react";
import {
  REPLY_ACTION,
  REPLY_ACTION_PARAMS_SCHEMA,
  REPLY_CATALOG_COMPONENTS,
  SAMPLE_REPLY_SPEC,
  validateReplyPayload,
  type InvalidReply,
  type ReplyValidation,
  type ValidatedReply,
} from "@tinybot/protocol";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Restricted presentational catalog for Vercel json-render reply blocks.
 * The catalog and validator live in @tinybot/protocol so the Bot DO and the
 * web client accept exactly the same trees, props and actions.
 */
export {
  REPLY_ACTION,
  SAMPLE_REPLY_SPEC,
  validateReplyPayload,
  type InvalidReply,
  type ReplyValidation,
  type ValidatedReply,
};

export const tinybotReplyCatalog = defineCatalog(schema, {
  components: REPLY_CATALOG_COMPONENTS,
  actions: {
    REPLY_ACTION: {
      description: "Send a single validated reply message as the user.",
      params: REPLY_ACTION_PARAMS_SCHEMA,
    },
  },
});

export const { registry: tinybotReplyRegistry } = defineRegistry(tinybotReplyCatalog, {
  components: {
    Card: ({ props, children }) => (
      <div className="replyCard">
        {props.title ? <div className="replyCardTitle">{props.title}</div> : null}
        <div className="replyStack">{children}</div>
      </div>
    ),
    Stack: ({ props, children }) => (
      <div
        className={cn(
          "replyStack",
          props.gap === "sm" && "gap-1.5",
          props.gap === "lg" && "gap-4",
        )}
      >
        {children}
      </div>
    ),
    Text: ({ props }) => <p className="replyText">{props.text}</p>,
    Badge: ({ props }) => <span className="replyBadge">{props.label}</span>,
    KeyValue: ({ props }) => (
      <div className="replyKeyValue">
        <span>{props.label}</span>
        <b>{props.value}</b>
      </div>
    ),
    List: ({ props }) => (
      <ul className="replyList">
        {(props.items ?? []).map((item, index) => (
          <li key={index}>{item}</li>
        ))}
      </ul>
    ),
    Divider: () => <hr className="replyDivider" />,
    ActionButton: ({ props, emit }) => (
      <Button
        size="sm"
        variant={props.variant === "subtle" ? "surface" : "solid"}
        className="replyAction self-start rounded-full"
        onPress={() => emit("press")}
      >
        {props.label}
      </Button>
    ),
  },
  actions: {
    REPLY_ACTION: async () => {
      // The live handler is supplied by ReplyContent via JSONUIProvider.
    },
  },
});

export type ReplySpec = Spec;
