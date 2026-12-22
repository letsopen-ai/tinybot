import { createContext, useContext } from "react";
import { defineCatalog, type Spec } from "@json-render/core";
import { defineRegistry, schema, type ComponentRenderProps } from "@json-render/react";
import {
  REPLY_ACTION,
  REPLY_ACTION_PARAMS_SCHEMA,
  REPLY_CATALOG_COMPONENTS,
  SAMPLE_REPLY_SPEC,
  validateReplyPayload,
  type InvalidReply,
  type ReplyValidation,
  type ValidatedReply,
} from "@tinybots/protocol";
import { Button } from "@/components/ui/button";
import { SecretSetupCard } from "@/components/SecretSetupCard";
import { cn } from "@/lib/utils";

/**
 * Restricted presentational catalog for Vercel json-render reply blocks.
 * The catalog and validator live in @tinybots/protocol so the Bot DO and the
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

export const tinybotsReplyCatalog = defineCatalog(schema, {
  components: REPLY_CATALOG_COMPONENTS,
  actions: {
    REPLY_ACTION: {
      description: "Send a single validated reply message as the user.",
      params: REPLY_ACTION_PARAMS_SCHEMA,
    },
  },
});

export interface ReplyActionContextValue {
  pressElement?: (element: unknown) => void;
}

export const ReplyActionContext = createContext<ReplyActionContextValue | null>(null);

const { registry: baseReplyRegistry } = defineRegistry(tinybotsReplyCatalog, {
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
    ActionButton: () => null,
    ConnectorSecret: ({ props }) => <SecretSetupCard provider={props.provider} />,
  },
  actions: {
    REPLY_ACTION: async () => {
      // The live handler is supplied by ReplyContent via JSONUIProvider.
    },
  },
});

type ReplyActionButtonProps = { label: string; variant?: "primary" | "subtle" };

function ReplyActionButton({ element, emit }: ComponentRenderProps<ReplyActionButtonProps>) {
  const context = useContext(ReplyActionContext);
  const props = element.props;
  const subtle = props.variant === "subtle";
  return (
    <Button
      size="sm"
      variant={subtle ? "surface" : "solid"}
      className={`replyAction ${subtle ? "replyActionSubtle" : "replyActionPrimary"} self-start rounded-full`}
      onPress={() => {
        if (context?.pressElement) context.pressElement(element);
        else emit("press");
      }}
    >
      {props.label}
    </Button>
  );
}

export const tinybotsReplyRegistry = {
  ...baseReplyRegistry,
  ActionButton: ReplyActionButton,
};

export type ReplySpec = Spec;
