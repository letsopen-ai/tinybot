import { createContext, useContext } from "react";
import { defineCatalog, type Spec } from "@json-render/core";
import { defineRegistry, schema, type ComponentRenderProps } from "@json-render/react";
import {
  REPLY_ACTION,
  REPLY_ACTION_PARAMS_SCHEMA,
  REPLY_CATALOG_COMPONENTS,
  SAMPLE_REPLY_SPEC,
  STREAMING_PENDING_TYPE,
  UNAVAILABLE_ITEM_TEXT,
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
  /** The card is still streaming, so nothing in it may act yet. */
  live?: boolean;
}

export const ReplyActionContext = createContext<ReplyActionContextValue | null>(null);

function ReplyPending() {
  return <div className="replyPending" aria-hidden="true" />;
}

/** The token field only appears once the finished reply is stored. */
function ReplySecretSetup({ provider }: { provider: "github" }) {
  const context = useContext(ReplyActionContext);
  return context?.live ? <ReplyPending /> : <SecretSetupCard provider={provider} />;
}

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
    Text: ({ props }) => (
      <p className={cn("replyText", props.text === UNAVAILABLE_ITEM_TEXT && "replyTextMissing")}>
        {props.text}
      </p>
    ),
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
    ConnectorSecret: ({ props }) => <ReplySecretSetup provider={props.provider} />,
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
  const binding = element.on?.press;
  const params = (Array.isArray(binding) ? binding[0] : binding)?.params;
  const message = typeof params?.message === "string" ? params.message.trim() : "";
  // The owner must always see what a tap will send as them.
  const differs = message.length > 0 && message.toLowerCase() !== props.label.trim().toLowerCase();
  return (
    <Button
      size="sm"
      variant={subtle ? "surface" : "solid"}
      isDisabled={context?.live === true}
      className={`replyAction ${subtle ? "replyActionSubtle" : "replyActionPrimary"} ${differs ? "replyActionDetailed" : ""} self-start rounded-full`}
      onPress={() => {
        if (context?.pressElement) context.pressElement(element);
        else emit("press");
      }}
    >
      {differs ? (
        <>
          <span>{props.label}</span>
          <span className="replyActionMessage">Sends “{message}”</span>
        </>
      ) : (
        props.label
      )}
    </Button>
  );
}

export const tinybotsReplyRegistry = {
  ...baseReplyRegistry,
  ActionButton: ReplyActionButton,
  [STREAMING_PENDING_TYPE]: ReplyPending,
};

export type ReplySpec = Spec;
