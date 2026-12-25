import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ReplyBlock } from "@tinybots/protocol";
import { Icon } from "@/components/Icon";
import { useResolvedScheme } from "@/lib/appearance";
import { createRateLimiter, parseArtifactMessage } from "@/lib/artifact-bridge";
import "@/styles/artifacts.css";

export type ArtifactBlock = Extract<ReplyBlock, { type: "artifact" }>;

export interface ArtifactHost {
  botId: string;
  botName: string;
  /** Puts text in the composer. It must never send. */
  onSuggest?: (text: string) => void;
}

const START_HEIGHT = { html: 320, mermaid: 240 } as const;
/** The frame reports in before its own code runs, so silence means an error page. */
const READY_TIMEOUT_MS = 4000;

type SourceState = { status: "loading" | "failed" | "gone" } | { status: "ready"; text: string };

function ArtifactSource({ url }: { url: string }) {
  const [source, setSource] = useState<SourceState>({ status: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    fetch(url, { credentials: "same-origin", cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (response.status === 404) return setSource({ status: "gone" });
        if (!response.ok) throw new Error(`source request failed (${response.status})`);
        setSource({ status: "ready", text: await response.text() });
      })
      .catch(() => {
        if (!controller.signal.aborted) setSource({ status: "failed" });
      });
    return () => controller.abort();
  }, [url]);
  if (source.status === "ready") {
    return (
      <pre className="artifactSource" tabIndex={0} aria-label="Source">
        {source.text}
      </pre>
    );
  }
  return (
    <p className="artifactNote" role="status">
      {source.status === "loading"
        ? "Loading source…"
        : source.status === "gone"
          ? "This is no longer stored."
          : "Couldn't load the source."}
    </p>
  );
}

/**
 * Frame around one sandboxed artifact. HTML runs only after a click. Diagrams
 * draw on their own: their frame runs our Mermaid code, not the bot's.
 */
export function ArtifactViewer({ block, host }: { block: ArtifactBlock; host: ArtifactHost }) {
  const diagram = block.kind === "mermaid";
  const scheme = useResolvedScheme();
  const titleId = useId();
  const rootRef = useRef<HTMLElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const fullButtonRef = useRef<HTMLButtonElement>(null);
  const [run, setRun] = useState<{ src: string; attempt: number } | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const [height, setHeight] = useState(block.height ?? START_HEIGHT[block.kind]);
  const [full, setFull] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const [suggested, setSuggested] = useState(false);

  const base = `/api/bots/${encodeURIComponent(host.botId)}/artifacts/${encodeURIComponent(block.artifactId)}`;
  const start = () => {
    setStatus("loading");
    setSuggested(false);
    // The scheme is fixed at start: later changes go over the bridge, because a
    // new address would restart the page.
    setRun((previous) => ({
      src: `${base}?scheme=${scheme}`,
      attempt: (previous?.attempt ?? 0) + 1,
    }));
  };
  const stop = () => {
    setRun(null);
    setSuggested(false);
    setHeight(block.height ?? START_HEIGHT[block.kind]);
  };

  // A diagram loads its 2.7 MB renderer only when it is close to the screen.
  useEffect(() => {
    if (!diagram) return;
    const element = rootRef.current;
    if (!element || typeof IntersectionObserver === "undefined") return start();
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        start();
      },
      { rootMargin: "300px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [diagram, base]);

  const onSuggestRef = useRef(host.onSuggest);
  onSuggestRef.current = host.onSuggest;
  const schemeRef = useRef(scheme);
  schemeRef.current = scheme;
  const postTheme = () => {
    // The frame has an opaque origin, so "*" is the only target that reaches it.
    frameRef.current?.contentWindow?.postMessage({ type: "theme", scheme: schemeRef.current }, "*");
  };

  useEffect(() => {
    if (!run) return;
    const allowResize = createRateLimiter(20, 1000);
    const allowSuggestion = createRateLimiter(1, 1000);
    const onMessage = (event: MessageEvent) => {
      const frame = frameRef.current?.contentWindow;
      if (!frame || event.source !== frame || event.origin !== "null") return;
      const message = parseArtifactMessage(event.data);
      if (!message) return;
      if (message.type === "ready") {
        setStatus("ready");
        postTheme();
      } else if (message.type === "resize") {
        if (allowResize()) setHeight(message.height);
      } else if (!diagram && onSuggestRef.current && allowSuggestion()) {
        onSuggestRef.current(message.text);
        setSuggested(true);
      }
    };
    window.addEventListener("message", onMessage);
    const timer = setTimeout(() => {
      setStatus((current) => (current === "loading" ? "failed" : current));
    }, READY_TIMEOUT_MS);
    return () => {
      window.removeEventListener("message", onMessage);
      clearTimeout(timer);
    };
  }, [run, diagram]);

  useEffect(() => {
    if (status === "ready") postTheme();
  }, [scheme, status]);

  // Moving an iframe in the page restarts it. A popover covers the whole screen
  // from where it already is, even inside a transformed or clipped parent.
  useLayoutEffect(() => {
    const element = rootRef.current;
    if (!element || !full) return;
    if (typeof element.showPopover === "function") {
      element.setAttribute("popover", "manual");
      element.showPopover();
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFull(false);
    };
    window.addEventListener("keydown", onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
      element.removeAttribute("popover");
      fullButtonRef.current?.focus();
    };
  }, [full]);

  return (
    <section
      ref={rootRef}
      className={`artifactViewer${full ? " full" : ""}`}
      aria-labelledby={titleId}
      {...(full ? { role: "dialog" } : {})}
      data-kind={block.kind}
    >
      <div className="artifactHeader">
        <div className="artifactHeading">
          <span className="artifactMaker">Made by {host.botName}</span>
          <span className="artifactTitle" id={titleId}>
            {block.title}
          </span>
        </div>
        <span className="artifactBadge">{diagram ? "Diagram" : "Interactive"}</span>
      </div>

      <div className="artifactStage">
        {run && status !== "failed" ? (
          <iframe
            key={run.attempt}
            ref={frameRef}
            className="artifactFrame"
            title={`${block.title}, made by ${host.botName}`}
            // Never add allow-same-origin: the page would become part of the app.
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            src={run.src}
            style={full ? undefined : { height }}
          />
        ) : run ? (
          <div className="artifactStart" role="status">
            <p>Couldn't load this. It may no longer be stored.</p>
            <button type="button" className="artifactRun" onClick={start}>
              Try again
            </button>
          </div>
        ) : diagram ? (
          <div className="artifactStart" style={{ minHeight: height }} />
        ) : (
          <div className="artifactStart">
            <button type="button" className="artifactRun" onClick={start}>
              <Icon name="play" size={16} />
              Run
            </button>
            <p>Runs in a sandbox. Don't type passwords or keys into it.</p>
          </div>
        )}
      </div>

      {suggested ? (
        <p className="artifactNote" role="status">
          Added to your message box. Nothing is sent until you send it.
        </p>
      ) : null}
      {showSource ? <ArtifactSource url={`${base}/source`} /> : null}

      <div className="artifactTools">
        {run && !diagram ? (
          <button type="button" className="artifactTool" aria-label={`Stop ${block.title}`} onClick={stop}>
            <Icon name="stop" size={14} />
            Stop
          </button>
        ) : null}
        <button
          type="button"
          className="artifactTool"
          aria-expanded={showSource}
          onClick={() => setShowSource((value) => !value)}
        >
          {showSource ? "Hide source" : "View source"}
        </button>
        <button
          ref={fullButtonRef}
          type="button"
          className="artifactTool"
          onClick={() => setFull((value) => !value)}
        >
          {full ? "Close full screen" : "Full screen"}
        </button>
      </div>
    </section>
  );
}
