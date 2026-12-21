import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Dialog, Modal, ModalOverlay } from "react-aria-components";
import type { ApiImage } from "@tinybots/protocol";
import { Icon } from "./Icon";
import { Button } from "./ui/button";

type LoadState =
  | { status: "loading" }
  | { status: "ready"; url: string }
  | { status: "gone" }
  | { status: "failed" };

interface CacheEntry {
  state: LoadState;
  listeners: Set<(state: LoadState) => void>;
  started: boolean;
  controller?: AbortController;
  objectUrl?: string;
}

interface ImageViewerState {
  image: ApiImage;
  url: string;
  alt: string;
  returnFocus: HTMLElement | null;
}

interface ImageActions {
  getState: (key: string) => LoadState;
  subscribe: (key: string, listener: (state: LoadState) => void) => () => void;
  ensure: (key: string, url: string) => void;
  retry: (key: string, url: string) => void;
  openViewer: (viewer: ImageViewerState) => void;
}

const ImageLightboxContext = createContext<ImageActions | null>(null);
const LOADING: LoadState = { status: "loading" };

function imageAlt(image: ApiImage): string {
  if (image.caption) return image.caption;
  return image.source === "computer"
    ? `Screenshot from ${image.sourceLabel}`
    : `Image from ${image.sourceLabel}`;
}

function imageKey(botId: string, image: ApiImage): string {
  return `${botId}:${image.id}`;
}

function imageUrl(botId: string, image: ApiImage): string {
  return `/api/bots/${encodeURIComponent(botId)}/images/${encodeURIComponent(image.id)}`;
}

function fitScaleFor(image: ApiImage): number {
  const viewportWidth =
    typeof window === "undefined" ? image.width : window.innerWidth;
  const viewportHeight =
    typeof window === "undefined" ? image.height : window.innerHeight;
  const availableWidth = Math.max(160, viewportWidth - 32);
  const availableHeight = Math.max(160, viewportHeight - 104);
  return Math.min(1, availableWidth / image.width, availableHeight / image.height);
}

export function ImageLightboxProvider({ children }: { children: ReactNode }) {
  const entries = useRef(new Map<string, CacheEntry>());
  const [viewer, setViewer] = useState<ImageViewerState | null>(null);

  const entryFor = useCallback((key: string): CacheEntry => {
    let entry = entries.current.get(key);
    if (!entry) {
      entry = { state: LOADING, listeners: new Set(), started: false };
      entries.current.set(key, entry);
    }
    return entry;
  }, []);

  const emit = useCallback((entry: CacheEntry) => {
    for (const listener of [...entry.listeners]) listener(entry.state);
  }, []);

  const start = useCallback(
    (key: string, url: string, force: boolean) => {
      const entry = entryFor(key);
      if (entry.started && !force) return;
      entry.started = true;
      entry.controller?.abort();
      if (entry.objectUrl) {
        URL.revokeObjectURL(entry.objectUrl);
        entry.objectUrl = undefined;
      }
      entry.state = LOADING;
      emit(entry);
      const controller = new AbortController();
      entry.controller = controller;
      fetch(url, {
        credentials: "same-origin",
        cache: "no-store",
        signal: controller.signal,
      })
        .then(async (response): Promise<LoadState> => {
          if (response.status === 404 || response.status === 410) {
            return { status: "gone" };
          }
          if (!response.ok) throw new Error(`image request failed (${response.status})`);
          const blob = await response.blob();
          return { status: "ready", url: URL.createObjectURL(blob) };
        })
        .then((state) => {
          if (entry.controller !== controller) return;
          entry.controller = undefined;
          if (state.status === "ready") entry.objectUrl = state.url;
          entry.state = state;
          emit(entry);
        })
        .catch((error: unknown) => {
          if (entry.controller !== controller) return;
          entry.controller = undefined;
          if (error instanceof Error && error.name === "AbortError") return;
          entry.state = { status: "failed" };
          emit(entry);
        });
    },
    [emit, entryFor],
  );

  useEffect(
    () => () => {
      for (const entry of entries.current.values()) {
        entry.controller?.abort();
        if (entry.objectUrl) URL.revokeObjectURL(entry.objectUrl);
      }
      entries.current.clear();
    },
    [],
  );

  const getState = useCallback(
    (key: string) => entries.current.get(key)?.state ?? LOADING,
    [],
  );
  const subscribe = useCallback(
    (key: string, listener: (state: LoadState) => void) => {
      const entry = entryFor(key);
      entry.listeners.add(listener);
      return () => {
        entry.listeners.delete(listener);
      };
    },
    [entryFor],
  );
  const ensure = useCallback(
    (key: string, url: string) => start(key, url, false),
    [start],
  );
  const retry = useCallback(
    (key: string, url: string) => start(key, url, true),
    [start],
  );
  const openViewer = useCallback((next: ImageViewerState) => setViewer(next), []);
  const closeViewer = useCallback(() => setViewer(null), []);

  const value = useMemo(
    () => ({ getState, subscribe, ensure, retry, openViewer }),
    [ensure, getState, openViewer, retry, subscribe],
  );

  return (
    <ImageLightboxContext.Provider value={value}>
      {children}
      <ImageViewerHost viewer={viewer} onClose={closeViewer} />
    </ImageLightboxContext.Provider>
  );
}

function useImageActions(): ImageActions {
  const actions = useContext(ImageLightboxContext);
  if (!actions) {
    throw new Error("BotImage must be rendered inside ImageLightboxProvider");
  }
  return actions;
}

function useBotImage(botId: string, image: ApiImage) {
  const actions = useImageActions();
  const key = imageKey(botId, image);
  const url = imageUrl(botId, image);
  const [state, setState] = useState<LoadState>(() => actions.getState(key));

  useEffect(() => {
    setState(actions.getState(key));
    const unsubscribe = actions.subscribe(key, setState);
    actions.ensure(key, url);
    return unsubscribe;
  }, [actions, key, url]);

  const open = (returnFocus: HTMLElement | null) => {
    if (state.status !== "ready") return;
    actions.openViewer({
      image,
      url: state.url,
      alt: imageAlt(image),
      returnFocus,
    });
  };

  return { state, retry: () => actions.retry(key, url), open };
}

function ImageViewerHost({
  viewer,
  onClose,
}: {
  viewer: ImageViewerState | null;
  onClose: () => void;
}) {
  if (!viewer) return null;
  return <ImageViewer viewer={viewer} onClose={onClose} />;
}

function ImageViewer({
  viewer,
  onClose,
}: {
  viewer: ImageViewerState;
  onClose: () => void;
}) {
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const [fitScale, setFitScale] = useState(() => fitScaleFor(viewer.image));
  const [scale, setScale] = useState(fitScale);
  const [fitted, setFitted] = useState(true);

  // One opening, one effect. The chat can re-render on every streamed token,
  // so this must not depend on the onClose prop identity.
  useEffect(() => {
    const previous = viewer.returnFocus ?? (document.activeElement as HTMLElement | null);
    closeRef.current?.focus();
    return () => previous?.focus?.();
  }, []);

  useEffect(() => {
    const onResize = () => setFitScale(fitScaleFor(viewer.image));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [viewer.image.height, viewer.image.width]);

  useEffect(() => {
    if (fitted) setScale(fitScale);
  }, [fitScale, fitted]);

  const percent = Math.round(scale * 100);
  const width = Math.max(1, Math.round(viewer.image.width * scale));
  const height = Math.max(1, Math.round(viewer.image.height * scale));

  const zoomBy = (delta: number) => {
    setFitted(false);
    setScale((current) =>
      Math.max(0.1, Math.min(4, Math.round((current + delta) * 100) / 100)),
    );
  };
  const toggleView = () => {
    if (Math.abs(scale - 1) < 0.001) {
      setFitted(true);
      setScale(fitScale);
    } else {
      setFitted(false);
      setScale(1);
    }
  };

  return (
    <ModalOverlay
      isOpen
      isDismissable
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      className="imageViewerOverlay"
    >
      <Modal className="imageViewerModal">
        <Dialog
          aria-labelledby={titleId}
          className="imageViewer"
          onClick={(event) => {
            if (event.target === event.currentTarget) onClose();
          }}
        >
          <div className="imageViewerBar">
            <span id={titleId} className="imageViewerTitle">
              {viewer.alt}
            </span>
            <div className="imageViewerTools">
              <button
                type="button"
                className="imageViewerTool"
                aria-label="Zoom out"
                disabled={scale <= 0.1}
                onClick={() => zoomBy(-0.25)}
              >
                −
              </button>
              <span className="imageViewerZoom">{percent}%</span>
              <button
                type="button"
                className="imageViewerTool"
                aria-label="Zoom in"
                disabled={scale >= 4}
                onClick={() => zoomBy(0.25)}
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
            <div
              className="imageViewerCanvas"
              onClick={(event) => {
                if (event.target === event.currentTarget) onClose();
              }}
            >
              <button
                type="button"
                className="imageViewerImageToggle"
                aria-label={
                  Math.abs(scale - 1) < 0.001
                    ? "Fit image to window"
                    : "Show image at full size"
                }
                onClick={toggleView}
              >
                <img
                  src={viewer.url}
                  alt={viewer.alt}
                  width={width}
                  height={height}
                  style={{ width: `${width}px`, height: `${height}px` }}
                />
              </button>
            </div>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

export function BotImage({ botId, image }: { botId: string; image: ApiImage }) {
  const { state, retry, open } = useBotImage(botId, image);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const alt = imageAlt(image);
  const maxHeight = 640;
  const heightLimitedWidth = (Math.max(1, image.width) / Math.max(1, image.height)) * maxHeight;

  return (
    <figure className={`botImageFigure${image.caption ? " captioned" : ""}`}>
      <div
        className="botImageFrame"
        style={{
          aspectRatio: `${image.width} / ${image.height}`,
          width: `min(100%, ${Math.max(1, Math.min(image.width, heightLimitedWidth)).toFixed(2)}px)`,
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
            onClick={() => open(buttonRef.current)}
          >
            <img src={state.url} alt={alt} width={image.width} height={image.height} />
          </button>
        ) : null}
      </div>
      {image.caption ? <figcaption>{image.caption}</figcaption> : null}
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
