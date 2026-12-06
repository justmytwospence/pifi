import { Copy, Download, X, ZoomIn, ZoomOut } from "lucide-react";
import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { cn } from "../../lib/cn";
import {
  fitViewport,
  type Point,
  panBy,
  resizeViewport,
  type Size,
  toggleZoom,
  type Viewport,
  wheelFactor,
  zoomAt,
} from "../../lib/imageViewport";
import { unrotatePoint } from "../../lib/screenRotation";
import { IconButton } from "./IconButton";
import { TextLink } from "./TextLink";
import { toast } from "./Toast";

export interface ImageViewerProps {
  src: string;
  alt: string;
  /** Pixel size when known, so the first frame is already fitted. */
  width: number | null;
  height: number | null;
  downloadName: string;
  mimeType: string;
  onRetry?: () => void;
  /** `bar`: the controls are a row above the image. `overlay`: they float over it and a tap hides them. */
  chrome?: "bar" | "overlay";
  /** Degrees the viewer is drawn turned (clockwise), so pointers map into its own frame. */
  rotation?: number;
  /** More controls, before Copy and Download. */
  actions?: ReactNode;
  onClose?: () => void;
  className?: string;
}

const STEP = 1.25;
const TAP_MS = 250;
const DOUBLE_TAP_MS = 300;
const TAP_SLOP = 8;
const DOUBLE_TAP_SLOP = 24;

/**
 * An image you can zoom and pan: wheel at the pointer, drag, pinch, double click or tap to switch
 * between fit and zoomed, and the keyboard. A resize (a phone turning) refits a fitted image and
 * keeps the middle of a zoomed one.
 */
export function ImageViewer({
  src,
  alt,
  width,
  height,
  downloadName,
  mimeType,
  onRetry,
  chrome = "bar",
  rotation = 0,
  actions,
  onClose,
  className,
}: ImageViewerProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<Size>({ w: 0, h: 0 });
  const [natural, setNatural] = useState<Size | null>(
    width && height ? { w: width, h: height } : null,
  );
  const [vp, setVp] = useState<Viewport>({ scale: 1, x: 0, y: 0 });
  const [failed, setFailed] = useState(false);
  const [barShown, setBarShown] = useState(true);
  const overlay = chrome === "overlay";

  const boxRef = useRef(box);
  const imgRef = useRef(natural);
  const vpRef = useRef(vp);
  imgRef.current = natural;
  vpRef.current = vp;
  const rotationRef = useRef(rotation);
  rotationRef.current = rotation;
  const fitted = useRef(true);
  const pointers = useRef(new Map<number, Point>());
  const pinch = useRef<{ dist: number; mid: Point } | null>(null);
  const tap = useRef<{ x: number; y: number; t: number; moved: boolean; multi: boolean } | null>(
    null,
  );
  const lastTap = useRef<{ x: number; y: number; t: number } | null>(null);
  const tapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const set = useCallback((v: Viewport, keepFitted = false) => {
    fitted.current = keepFitted;
    vpRef.current = v;
    setVp(v);
  }, []);
  const fit = () => {
    const img = imgRef.current;
    if (img && boxRef.current.w > 0) set(fitViewport(img, boxRef.current), true);
  };

  // A new image starts fitted.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when the image changes
  useEffect(() => {
    fitted.current = true;
    setFailed(false);
    setNatural(width && height ? { w: width, h: height } : null);
  }, [src]);

  // Fitted: follow the image's size and the box.
  useEffect(() => {
    if (natural && box.w > 0 && box.h > 0 && fitted.current) setVp(fitViewport(natural, box));
  }, [natural, box]);

  // The box changes (a rotation, a pane resize): refit, or keep the middle of a zoomed image.
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const to = { w: entry.contentRect.width, h: entry.contentRect.height };
      const from = boxRef.current;
      boxRef.current = to;
      pointers.current.clear();
      pinch.current = null;
      tap.current = null;
      setBox(to);
      const img = imgRef.current;
      if (img && !fitted.current) set(resizeViewport(vpRef.current, img, from, to));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [set]);

  // The wheel needs a non-passive listener to stop the page from scrolling.
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const img = imgRef.current;
      if (!img) return;
      e.preventDefault();
      const p = toStage(el, e, rotationRef.current);
      set(zoomAt(vpRef.current, wheelFactor(e.deltaY, e.deltaMode), p, img, boxRef.current));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [set]);

  useEffect(
    () => () => {
      if (tapTimer.current) clearTimeout(tapTimer.current);
    },
    [],
  );

  const local = (e: { clientX: number; clientY: number }): Point =>
    toStage(stageRef.current!, e, rotationRef.current);

  const onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    stageRef.current?.setPointerCapture(e.pointerId);
    const p = local(e);
    pointers.current.set(e.pointerId, p);
    if (pointers.current.size === 1) {
      tap.current = { x: p.x, y: p.y, t: Date.now(), moved: false, multi: false };
    } else {
      if (tap.current) tap.current.multi = true;
      const [a, b] = [...pointers.current.values()];
      if (a && b) {
        pinch.current = {
          dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
          mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        };
      }
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    const prev = pointers.current.get(e.pointerId);
    const img = imgRef.current;
    if (!prev || !img) return;
    const p = local(e);
    pointers.current.set(e.pointerId, p);
    if (tap.current && Math.hypot(p.x - tap.current.x, p.y - tap.current.y) > TAP_SLOP) {
      tap.current.moved = true;
    }
    if (pointers.current.size >= 2 && pinch.current) {
      const [a, b] = [...pointers.current.values()];
      if (!a || !b) return;
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      let v = zoomAt(vpRef.current, dist / pinch.current.dist, mid, img, boxRef.current);
      v = panBy(v, mid.x - pinch.current.mid.x, mid.y - pinch.current.mid.y, img, boxRef.current);
      pinch.current = { dist, mid };
      set(v);
    } else if (
      pointers.current.size === 1 &&
      (!tap.current || tap.current.moved || tap.current.multi)
    ) {
      set(panBy(vpRef.current, p.x - prev.x, p.y - prev.y, img, boxRef.current));
    }
  };

  const onPointerEnd = (e: PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    const p = local(e);
    pointers.current.delete(e.pointerId);
    pinch.current = null;
    // The finger left that remains starts a fresh drag from where it is.
    if (pointers.current.size > 0) return;
    const t = tap.current;
    tap.current = null;
    if (e.type === "pointercancel" || !t || t.moved || t.multi || Date.now() - t.t > TAP_MS) return;
    const img = imgRef.current;
    const last = lastTap.current;
    if (
      last &&
      Date.now() - last.t < DOUBLE_TAP_MS &&
      Math.hypot(p.x - last.x, p.y - last.y) < DOUBLE_TAP_SLOP
    ) {
      lastTap.current = null;
      if (tapTimer.current) clearTimeout(tapTimer.current);
      if (img) set(toggleZoom(vpRef.current, p, img, boxRef.current));
      return;
    }
    lastTap.current = { x: p.x, y: p.y, t: Date.now() };
    if (overlay) {
      if (tapTimer.current) clearTimeout(tapTimer.current);
      tapTimer.current = setTimeout(() => {
        lastTap.current = null;
        setBarShown((s) => !s);
      }, DOUBLE_TAP_MS);
    }
  };

  const zoomBy = (factor: number) => {
    const img = imgRef.current;
    const b = boxRef.current;
    if (img) set(zoomAt(vpRef.current, factor, { x: b.w / 2, y: b.h / 2 }, img, b));
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const img = imgRef.current;
    if (!img || e.ctrlKey || e.metaKey || e.altKey) return;
    const b = boxRef.current;
    const move = e.shiftKey ? 160 : 40;
    const pan = (dx: number, dy: number) => set(panBy(vpRef.current, dx, dy, img, b));
    switch (e.key) {
      case "+":
      case "=":
        zoomBy(STEP);
        break;
      case "-":
        zoomBy(1 / STEP);
        break;
      case "0":
        fit();
        break;
      case "1":
        set(zoomAt(vpRef.current, 1 / vpRef.current.scale, { x: b.w / 2, y: b.h / 2 }, img, b));
        break;
      case "ArrowLeft":
        pan(move, 0);
        break;
      case "ArrowRight":
        pan(-move, 0);
        break;
      case "ArrowUp":
        pan(0, move);
        break;
      case "ArrowDown":
        pan(0, -move);
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  const download = () => {
    const a = document.createElement("a");
    a.href = src;
    a.download = downloadName;
    a.click();
  };
  const canCopy = mimeType === "image/png" && typeof ClipboardItem !== "undefined";
  const copy = async () => {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "image/png": fetch(src, { credentials: "include" }).then((r) => r.blob()),
        }),
      ]);
      toast.success("Image copied");
    } catch {
      toast.error("Could not copy the image");
    }
  };

  const tone = overlay ? "text-white hover:bg-white/15 hover:text-white" : undefined;
  const toolbar = (
    <div
      className={cn(
        "flex items-center gap-1",
        overlay
          ? cn(
              "absolute inset-x-0 top-0 z-10 bg-black/60 px-2 py-1 text-white transition-opacity",
              !barShown && "pointer-events-none opacity-0",
            )
          : "border-b border-border px-2 py-1",
      )}
    >
      <IconButton
        size="sm"
        label="Zoom out"
        className={tone}
        icon={<ZoomOut className="size-4" />}
        onClick={() => zoomBy(1 / STEP)}
      />
      <button
        type="button"
        aria-label="Fit to window"
        title="Fit to window"
        onClick={fit}
        className={cn(
          "tap min-w-12 rounded-md px-2 text-center text-sm tabular-nums",
          overlay
            ? "text-white hover:bg-white/15"
            : "text-muted hover:bg-surface-2 hover:text-text",
        )}
      >
        {Math.round(vp.scale * 100)}%
      </button>
      <IconButton
        size="sm"
        label="Zoom in"
        className={tone}
        icon={<ZoomIn className="size-4" />}
        onClick={() => zoomBy(STEP)}
      />
      <div className="min-w-0 flex-1" />
      {actions}
      {canCopy && (
        <IconButton
          size="sm"
          label="Copy image"
          className={tone}
          icon={<Copy className="size-4" />}
          onClick={() => void copy()}
        />
      )}
      <IconButton
        size="sm"
        label="Download"
        className={tone}
        icon={<Download className="size-4" />}
        onClick={download}
      />
      {overlay && onClose && (
        <IconButton
          size="sm"
          label="Close"
          className={tone}
          icon={<X className="size-4" />}
          onClick={onClose}
        />
      )}
    </div>
  );

  const ready = natural !== null && box.w > 0 && box.h > 0;
  return (
    <div className={cn("relative flex min-h-0 min-w-0 flex-col", overlay && "bg-black", className)}>
      {toolbar}
      <div
        ref={stageRef}
        role="application"
        aria-label="Image viewer"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a pannable stage the keyboard drives
        tabIndex={0}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onKeyDown={onKeyDown}
        className={cn(
          "relative min-h-0 flex-1 touch-none overflow-hidden outline-none select-none",
          overlay ? "bg-black" : "bg-surface-2",
        )}
      >
        {failed ? (
          <div
            className={cn(
              "flex size-full flex-col items-center justify-center gap-2 text-sm",
              overlay ? "text-white" : "text-muted",
            )}
          >
            Image unavailable
            {onRetry && (
              <TextLink size="sm" onClick={onRetry}>
                Retry
              </TextLink>
            )}
          </div>
        ) : (
          <img
            src={src}
            alt={alt}
            draggable={false}
            onLoad={(e) => {
              const el = e.currentTarget;
              if (el.naturalWidth > 0 && el.naturalHeight > 0) {
                setNatural({ w: el.naturalWidth, h: el.naturalHeight });
              }
            }}
            onError={() => setFailed(true)}
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              maxWidth: "none",
              width: natural?.w,
              height: natural?.h,
              transformOrigin: "0 0",
              transform: `translate(${vp.x}px, ${vp.y}px) scale(${vp.scale})`,
              visibility: ready ? "visible" : "hidden",
            }}
          />
        )}
      </div>
    </div>
  );
}

/** A client point in the stage's own coordinates, when the stage may be drawn turned. */
function toStage(
  el: HTMLElement,
  e: { clientX: number; clientY: number },
  rotation: number,
): Point {
  const r = el.getBoundingClientRect();
  if (!rotation) return { x: e.clientX - r.left, y: e.clientY - r.top };
  return unrotatePoint(
    { x: e.clientX - (r.left + r.width / 2), y: e.clientY - (r.top + r.height / 2) },
    rotation,
    { w: el.offsetWidth, h: el.offsetHeight },
  );
}
