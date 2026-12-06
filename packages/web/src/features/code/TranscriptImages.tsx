import type { MediaRef } from "@pifi/protocol";
import { RotateCw, Smartphone } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IconButton } from "../../components/ui/IconButton";
import { ImageViewer } from "../../components/ui/ImageViewer";
import { TextLink } from "../../components/ui/TextLink";
import { useFocusTrap, useScrollLock } from "../../components/ui/useFocusTrap";
import {
  type OrientationAccess,
  orientationAccess,
  primeOrientationAccess,
  requestOrientationAccess,
  useHeldRotation,
} from "../../components/ui/useHeldRotation";
import { cn } from "../../lib/cn";
import { nextQuarter, type Quarter } from "../../lib/screenRotation";
import { useCodeContext } from "./context";
import { mediaFileName, mediaUrl } from "./media";

/** Images of a transcript item: full width of the column under a tool's line, thumbnails in a message. */
export function TranscriptImages({
  sessionId,
  media,
  alt,
  variant,
}: {
  sessionId: string;
  media: MediaRef[];
  alt: string;
  variant: "full" | "thumb";
}) {
  const { openImage } = useCodeContext();
  const [local, setLocal] = useState<MediaRef | null>(null);
  const open = (m: MediaRef) => {
    // Still inside the tap: iOS only lets the motion sensor be renewed from one.
    primeOrientationAccess();
    if (openImage) openImage(m);
    else setLocal(m);
  };
  return (
    <>
      <div
        className={cn(
          variant === "full" ? "flex min-w-0 flex-col gap-2" : "flex min-w-0 flex-wrap gap-2",
        )}
      >
        {media.map((m, i) => (
          <TranscriptImage
            key={m.sha256}
            sessionId={sessionId}
            media={m}
            alt={media.length > 1 ? `${alt} (${i + 1} of ${media.length})` : alt}
            variant={variant}
            onOpen={() => open(m)}
          />
        ))}
      </div>
      {!openImage && (
        <ImageLightbox sessionId={sessionId} media={local} onClose={() => setLocal(null)} />
      )}
    </>
  );
}

function TranscriptImage({
  sessionId,
  media: m,
  alt,
  variant,
  onOpen,
}: {
  sessionId: string;
  media: MediaRef;
  alt: string;
  variant: "full" | "thumb";
  onOpen: () => void;
}) {
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  const known = m.width !== null && m.height !== null;
  const ratio = known ? m.width! / m.height! : null;
  // Never above its own size, nor 70% of the (small) viewport height: a phone turned sideways
  // still shows the whole image, and the browser bar moving never resizes it.
  const style =
    variant === "full"
      ? known
        ? {
            width: `min(100%, ${m.width}px, calc(70svh * ${ratio!.toFixed(4)}))`,
            aspectRatio: `${m.width} / ${m.height}`,
          }
        : undefined
      : { height: 80, width: ratio ? Math.min(160, Math.round(80 * ratio)) : 80 };
  if (failed) {
    return (
      <div
        style={style}
        className={cn(
          "flex min-h-20 max-w-full flex-col items-center justify-center gap-1 rounded-md border border-border bg-surface-2 p-2 text-xs text-muted",
        )}
      >
        Image unavailable
        <TextLink
          size="xs"
          onClick={() => {
            setFailed(false);
            setRetry((n) => n + 1);
          }}
        >
          Retry
        </TextLink>
      </div>
    );
  }
  return (
    <button
      type="button"
      aria-label="Open image"
      onClick={onOpen}
      style={style}
      className={cn(
        "block max-w-full cursor-zoom-in overflow-hidden rounded-md border border-border bg-surface-2",
        variant === "full" && !known && "w-fit",
      )}
    >
      <img
        src={mediaUrl(sessionId, m.sha256, retry)}
        alt={alt}
        width={m.width ?? undefined}
        height={m.height ?? undefined}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
        className={cn(
          "block",
          known ? "size-full" : "max-h-[70svh] max-w-full",
          variant === "thumb" ? "object-cover" : "object-contain",
        )}
      />
    </button>
  );
}

/** A transcript image over the whole screen, controls floating, safe areas respected. */
export function ImageLightbox({
  sessionId,
  media,
  onClose,
}: {
  sessionId: string;
  media: MediaRef | null;
  onClose: () => void;
}) {
  const [retry, setRetry] = useState(0);
  const sha = media?.sha256;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a different image starts clean
  useEffect(() => setRetry(0), [sha]);
  if (!media) return null;
  return (
    <Lightbox
      sessionId={sessionId}
      media={media}
      retry={retry}
      onRetry={() => setRetry((n) => n + 1)}
      onClose={onClose}
    />
  );
}

function Lightbox({
  sessionId,
  media,
  retry,
  onRetry,
  onClose,
}: {
  sessionId: string;
  media: MediaRef;
  retry: number;
  onRetry: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  useFocusTrap(ref, true, onClose);
  useScrollLock(true);
  const [access, setAccess] = useState<OrientationAccess>(orientationAccess);
  const held = useHeldRotation(access === "granted");
  // A turn by hand wins over the sensor until the image closes.
  const [manual, setManual] = useState<Quarter | null>(null);
  const rotation: Quarter = manual ?? held ?? 0;
  const [box, setBox] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      if (entry) setBox({ w: entry.contentRect.width, h: entry.contentRect.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const sideways = rotation === 90 || rotation === -90;
  const inner = sideways
    ? {
        width: box.h,
        height: box.w,
        left: (box.w - box.h) / 2,
        top: (box.h - box.w) / 2,
        transform: `rotate(${rotation}deg)`,
      }
    : {
        width: box.w,
        height: box.h,
        left: 0,
        top: 0,
        transform: rotation ? `rotate(${rotation}deg)` : undefined,
      };
  const onTone = "text-white hover:bg-white/15 hover:text-white";
  const actions = (
    <>
      {access === "prompt" && (
        <button
          type="button"
          onClick={() => {
            void requestOrientationAccess().then((ok) => {
              setAccess(ok ? "granted" : "denied");
              if (ok) setManual(null);
            });
          }}
          className="tap inline-flex items-center gap-1.5 rounded-md px-2 text-sm text-white hover:bg-white/15"
        >
          <Smartphone aria-hidden className="size-4" />
          Turn with phone
        </button>
      )}
      <IconButton
        size="sm"
        label="Rotate"
        className={onTone}
        icon={<RotateCw className="size-4" />}
        onClick={() => setManual(nextQuarter(rotation))}
      />
    </>
  );
  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-label="Image"
      tabIndex={-1}
      className="pifi-fade-in fixed inset-0 z-50 flex bg-black outline-none safe-px safe-pt safe-pb"
    >
      <div ref={boxRef} className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
        {box.w > 0 && (
          <div className="absolute flex" style={inner}>
            <ImageViewer
              chrome="overlay"
              onClose={onClose}
              rotation={rotation}
              actions={actions}
              className="size-full"
              src={mediaUrl(sessionId, media.sha256, retry)}
              alt="Image"
              width={media.width}
              height={media.height}
              mimeType={media.mimeType}
              downloadName={mediaFileName(media)}
              onRetry={onRetry}
            />
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
