/**
 * Drag tracking that works for mouse/pen (pointer events) and real touch
 * (touch events). On touch devices the browser claims a pan and fires
 * `pointercancel`, so pointer events alone never complete there; touch events
 * keep reporting until the browser commits to a native scroll. A touch drag
 * is therefore never reset by pointer events, only by touchend/touchcancel.
 */
export interface DragHandlers {
  /** Return false to ignore a gesture that starts on this target. */
  accept?: (target: EventTarget | null) => boolean;
  onStart?: () => void;
  onMove?: (dx: number, dy: number, input: "mouse" | "touch") => void;
  onEnd?: (dx: number, dy: number, input: "mouse" | "touch") => void;
}

export function attachDrag(el: HTMLElement, handlers: DragHandlers): () => void {
  let start: { x: number; y: number; input: "mouse" | "touch" } | null = null;

  function begin(x: number, y: number, input: "mouse" | "touch", target: EventTarget | null): void {
    if (handlers.accept && !handlers.accept(target)) {
      start = null;
      return;
    }
    start = { x, y, input };
    handlers.onStart?.();
  }

  function onPointerDown(event: PointerEvent): void {
    if (event.pointerType === "touch") return;
    begin(event.clientX, event.clientY, "mouse", event.target);
  }
  function onPointerMove(event: PointerEvent): void {
    if (!start || start.input !== "mouse") return;
    handlers.onMove?.(event.clientX - start.x, event.clientY - start.y, "mouse");
  }
  function onPointerUp(event: PointerEvent): void {
    if (!start || start.input !== "mouse") return;
    const { x, y } = start;
    start = null;
    handlers.onEnd?.(event.clientX - x, event.clientY - y, "mouse");
  }
  function onTouchStart(event: TouchEvent): void {
    const touch = event.touches[0];
    if (!touch || event.touches.length > 1) {
      start = null;
      return;
    }
    begin(touch.clientX, touch.clientY, "touch", event.target);
  }
  function onTouchMove(event: TouchEvent): void {
    const touch = event.touches[0];
    if (!start || start.input !== "touch" || !touch) return;
    handlers.onMove?.(touch.clientX - start.x, touch.clientY - start.y, "touch");
  }
  function onTouchEnd(event: TouchEvent): void {
    const touch = event.changedTouches[0];
    if (!start || start.input !== "touch" || !touch) return;
    const { x, y } = start;
    start = null;
    handlers.onEnd?.(touch.clientX - x, touch.clientY - y, "touch");
  }
  function cancel(): void {
    start = null;
  }
  // Chromium fires pointercancel right after the first touchmove of a vertical
  // pan, while touchmove/touchend keep coming. Only mouse/pen drags may be
  // cancelled by pointer events; touch drags end on touchend/touchcancel.
  function onPointerCancel(): void {
    if (start?.input === "mouse") start = null;
  }

  el.addEventListener("pointerdown", onPointerDown);
  el.addEventListener("pointermove", onPointerMove);
  el.addEventListener("pointerup", onPointerUp);
  el.addEventListener("pointercancel", onPointerCancel);
  el.addEventListener("touchstart", onTouchStart, { passive: true });
  el.addEventListener("touchmove", onTouchMove, { passive: true });
  el.addEventListener("touchend", onTouchEnd, { passive: true });
  el.addEventListener("touchcancel", cancel, { passive: true });
  return () => {
    el.removeEventListener("pointerdown", onPointerDown);
    el.removeEventListener("pointermove", onPointerMove);
    el.removeEventListener("pointerup", onPointerUp);
    el.removeEventListener("pointercancel", onPointerCancel);
    el.removeEventListener("touchstart", onTouchStart);
    el.removeEventListener("touchmove", onTouchMove);
    el.removeEventListener("touchend", onTouchEnd);
    el.removeEventListener("touchcancel", cancel);
  };
}
