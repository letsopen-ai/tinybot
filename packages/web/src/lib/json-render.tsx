import { createContext, useContext, type ReactNode } from "react";
import { ReplyActionContext } from "@/components/reply-ui/context";
import { ReplyChoices, ReplyForm } from "@/components/reply-ui/forms";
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
import { ReplyChart } from "@/components/reply-ui/chart";
import {
  ReplyKeyValues,
  ReplyMetrics,
  ReplyProgress,
  ReplyTable,
} from "@/components/reply-ui/data";
import {
  ReplyAccordion,
  ReplyChecklist,
  ReplyLinks,
  ReplySteps,
  ReplyTabs,
  ReplyTimeline,
} from "@/components/reply-ui/panels";
import {
  ReplyCallout,
  ReplyCode,
  ReplyDiff,
  ReplyHeading,
  ReplyQuote,
  type ReplyProps,
} from "@/components/reply-ui/text";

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

export { ReplyActionContext };
export type { ReplyActionContextValue } from "@/components/reply-ui/context";

function ReplyPending() {
  return <div className="replyPending" aria-hidden="true" />;
}

/** The token field only appears once the finished reply is stored. */
function ReplySecretSetup({ provider }: { provider: "github" }) {
  const context = useContext(ReplyActionContext);
  return context?.live ? <ReplyPending /> : <SecretSetupCard provider={provider} />;
}

/** A card inside a card is drawn flat, so borders never double up. */
const InsideCardContext = createContext(false);

function ReplyCard({ title, children }: { title?: string | undefined; children?: ReactNode }) {
  const nested = useContext(InsideCardContext);
  return (
    <div className={nested ? "replyCardFlat" : "replyCard"}>
      {title ? <div className="replyCardTitle">{title}</div> : null}
      <InsideCardContext.Provider value={true}>
        <div className="replyStack">{children}</div>
      </InsideCardContext.Provider>
    </div>
  );
}

function ReplyLinksElement(props: ReplyProps<"Links">) {
  const context = useContext(ReplyActionContext);
  return <ReplyLinks {...props} live={context?.live === true} />;
}

const { registry: baseReplyRegistry } = defineRegistry(tinybotsReplyCatalog, {
  components: {
    Card: ({ props, children }) => <ReplyCard title={props.title}>{children}</ReplyCard>,
    Stack: ({ props, children }) => (
      <div
        className={cn(
          "replyStack",
          props.direction === "horizontal" && "replyStackRow",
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
    Grid: ({ props, children }) => (
      <div className={`replyGrid replyGrid${props.columns ?? 2} replyWide`}>{children}</div>
    ),
    Section: ({ props, children }) => (
      <section className="replySection">
        {props.title ? <h4>{props.title}</h4> : null}
        {props.subtitle ? <p>{props.subtitle}</p> : null}
        <div className="replyStack">{children}</div>
      </section>
    ),
    Heading: ({ props }) => <ReplyHeading {...props} />,
    Callout: ({ props }) => <ReplyCallout {...props} />,
    Code: ({ props }) => <ReplyCode {...props} />,
    Diff: ({ props }) => <ReplyDiff {...props} />,
    Quote: ({ props }) => <ReplyQuote {...props} />,
    Tabs: ({ props }) => <ReplyTabs {...props} />,
    Accordion: ({ props }) => <ReplyAccordion {...props} />,
    KeyValues: ({ props }) => <ReplyKeyValues {...props} />,
    Table: ({ props }) => <ReplyTable {...props} />,
    Metrics: ({ props }) => <ReplyMetrics {...props} />,
    Chart: ({ props }) => <ReplyChart {...props} />,
    Progress: ({ props }) => <ReplyProgress {...props} />,
    Steps: ({ props }) => <ReplySteps {...props} />,
    Timeline: ({ props }) => <ReplyTimeline {...props} />,
    Checklist: ({ props }) => <ReplyChecklist {...props} />,
    Links: ({ props }) => <ReplyLinksElement {...props} />,
    Badge: ({ props }) => (
      <span className={cn("replyBadge", props.tone && `replyBadgeTone replyTone-${props.tone}`)}>
        {props.label}
      </span>
    ),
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
    Choices: () => null,
    Form: () => null,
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
  Choices: ReplyChoices,
  Form: ReplyForm,
  [STREAMING_PENDING_TYPE]: ReplyPending,
};

export type ReplySpec = Spec;
