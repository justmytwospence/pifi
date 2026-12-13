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

/** Stack tool images at reading width; group multiple sent images into a gallery. */
export function TranscriptImages({
  sessionId,
  media,
  alt,
  source,
}: {
  sessionId: string;
  media: MediaRef[];
  alt: string;
  source: "message" | "tool";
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
          "grid min-w-0 items-start gap-2",
          source === "message" && media.length > 1 ? "grid-cols-2" : "grid-cols-1",
        )}
      >
        {media.map((m, i) => (
          <TranscriptImage
            key={m.sha256}
            sessionId={sessionId}
            media={m}
            alt={media.length > 1 ? `${alt} (${i + 1} of ${media.length})` : alt}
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
  onOpen,
}: {
  sessionId: string;
  media: MediaRef;
  alt: string;
  onOpen: () => void;
}) {
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const known = m.width !== null && m.height !== null && m.width > 0 && m.height > 0;
  const dimensions = known ? { width: m.width!, height: m.height! } : natural;
  const small = dimensions && dimensions.width <= 160 && dimensions.height <= 160;
  const style = dimensions
    ? {
        aspectRatio: `${dimensions.width} / ${dimensions.height}`,
        ...(small ? { maxWidth: `min(100%, ${dimensions.width}px)` } : {}),
      }
    : undefined;
  if (failed) {
    return (
      <div className="flex min-h-20 min-w-0 flex-col items-center justify-center gap-1 rounded-md border border-border bg-surface-2 p-2 text-center text-xs text-muted">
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
      className="relative block w-full min-w-0 max-w-full cursor-zoom-in overflow-hidden rounded-md bg-surface-2 after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-1 after:ring-border after:ring-inset"
    >
      <img
        src={mediaUrl(sessionId, m.sha256, retry)}
        alt={alt}
        width={m.width ?? undefined}
        height={m.height ?? undefined}
        loading="lazy"
        decoding="async"
        onLoad={({ currentTarget: img }) => {
          if (!known && img.naturalWidth > 0 && img.naturalHeight > 0) {
            setNatural({ width: img.naturalWidth, height: img.naturalHeight });
          }
        }}
        onError={() => setFailed(true)}
        className="block h-auto w-full object-contain"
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
