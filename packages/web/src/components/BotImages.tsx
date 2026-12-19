import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ApiImage } from "@tinybot/protocol";
import { Icon } from "./Icon";
import { Button } from "./ui/button";

type LoadState =
  | { status: "loading" }
  | { status: "ready"; url: string }
  | { status: "gone" }
  | { status: "failed" };

function useImageBlob(url: string): { state: LoadState; retry: () => void } {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<LoadState>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | undefined;
    const controller = new AbortController();
    setState({ status: "loading" });
    fetch(url, {
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (response.status === 404 || response.status === 410) {
          if (!cancelled) setState({ status: "gone" });
          return;
        }
        if (!response.ok) throw new Error(`image request failed (${response.status})`);
        const blob = await response.blob();
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setState({ status: "ready", url: objectUrl });
      })
      .catch((error: unknown) => {
        if (cancelled || (error instanceof Error && error.name === "AbortError")) return;
        setState({ status: "failed" });
      });
    return () => {
      cancelled = true;
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url, attempt]);

  return { state, retry: () => setAttempt((value) => value + 1) };
}

function imageAlt(image: ApiImage): string {
  if (image.caption) return image.caption;
  return image.source === "computer"
    ? `Screenshot from ${image.sourceLabel}`
    : `Image from ${image.sourceLabel}`;
}

function ImageViewer({
  image,
  url,
  alt,
  onClose,
  returnFocus,
}: {
  image: ApiImage;
  url: string;
  alt: string;
  onClose: () => void;
  returnFocus: HTMLElement | null;
}) {
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const [scale, setScale] = useState(1);

  useEffect(() => {
    const previous = returnFocus ?? (document.activeElement as HTMLElement | null);
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
      previous?.focus?.();
    };
  }, [onClose, returnFocus]);

  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));

  return createPortal(
    <div
      className="imageViewer"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="imageViewerBar">
        <span id={titleId} className="imageViewerTitle">
          {alt}
        </span>
        <div className="imageViewerTools">
          <button
            type="button"
            className="imageViewerTool"
            aria-label="Zoom out"
            disabled={scale <= 0.5}
            onClick={() => setScale((value) => Math.max(0.5, Math.round((value - 0.25) * 100) / 100))}
          >
            −
          </button>
          <span className="imageViewerZoom" aria-hidden="true">
            {Math.round(scale * 100)}%
          </span>
          <button
            type="button"
            className="imageViewerTool"
            aria-label="Zoom in"
            disabled={scale >= 4}
            onClick={() => setScale((value) => Math.min(4, Math.round((value + 0.25) * 100) / 100))}
          >
            +
          </button>
          <button
            ref={closeRef}
            type="button"
            className="imageViewerClose"
            aria-label="Close image"
            onClick={onClose}
          >
            <Icon name="x" size={21} />
          </button>
        </div>
      </div>
      <div
        className="imageViewerScroll"
        onClick={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
      >
        <img
          src={url}
          alt={alt}
          width={width}
          height={height}
          style={{ width: `${width}px`, height: `${height}px`, maxWidth: "none", maxHeight: "none" }}
        />
      </div>
    </div>,
    document.body,
  );
}

export function BotImage({ botId, image }: { botId: string; image: ApiImage }) {
  const url = `/api/bots/${encodeURIComponent(botId)}/images/${encodeURIComponent(image.id)}`;
  const { state, retry } = useImageBlob(url);
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const alt = imageAlt(image);

  return (
    <figure className={`botImageFigure${image.caption ? " captioned" : ""}`}>
      <div
        className="botImageFrame"
        style={{
          aspectRatio: `${image.width} / ${image.height}`,
          maxWidth: `${Math.max(1, image.width)}px`,
        }}
      >
        {state.status === "loading" ? (
          <div className="botImageState" role="status">
            <span className="botImageSpinner" aria-hidden="true" />
            Loading image…
          </div>
        ) : null}
        {state.status === "gone" ? (
          <div className="botImageState" role="status">
            This image is no longer available.
          </div>
        ) : null}
        {state.status === "failed" ? (
          <div className="botImageState" role="alert">
            <span>The image could not be loaded.</span>
            <Button size="sm" onPress={retry}>
              Retry
            </Button>
          </div>
        ) : null}
        {state.status === "ready" ? (
          <button
            ref={buttonRef}
            type="button"
            className="botImageButton"
            aria-label={`Open image: ${alt}`}
            onClick={() => setOpen(true)}
          >
            <img src={state.url} alt={alt} width={image.width} height={image.height} />
          </button>
        ) : null}
      </div>
      {image.caption ? <figcaption>{image.caption}</figcaption> : null}
      {open && state.status === "ready" ? (
        <ImageViewer
          image={image}
          url={state.url}
          alt={alt}
          onClose={() => setOpen(false)}
          returnFocus={buttonRef.current}
        />
      ) : null}
    </figure>
  );
}

export function ImageGallery({ botId, images }: { botId: string; images: ApiImage[] }) {
  if (images.length === 0) return null;
  return (
    <div className={`botImageGallery${images.length > 1 ? " many" : ""}`}>
      {images.map((image) => (
        <BotImage key={image.id} botId={botId} image={image} />
      ))}
    </div>
  );
}
