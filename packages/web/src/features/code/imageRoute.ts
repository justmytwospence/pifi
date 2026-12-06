import { MediaRef } from "@pifi/protocol";
import { useLocation, useNavigate } from "react-router";

/** The image a history entry opened full screen (`location.state.syImage`), if any. */
export function imageOf(state: unknown): MediaRef | null {
  const r = MediaRef.safeParse((state as { syImage?: unknown } | null)?.syImage);
  return r.success ? r.data : null;
}

/**
 * The full-screen image as a history entry, so Back closes it. It lives in the route, above the
 * mobile and compact layouts: turning a phone swaps one for the other and must not close it.
 */
export function useImageRoute(): {
  image: MediaRef | null;
  openImage: (m: MediaRef) => void;
  closeImage: () => void;
} {
  const location = useLocation();
  const navigate = useNavigate();
  const image = imageOf(location.state);
  const here = location.pathname + location.search;
  return {
    image,
    openImage: (m) =>
      navigate(here, {
        state: { ...((location.state as object | null) ?? {}), syImage: m, syImagePushed: true },
      }),
    closeImage: () => {
      const {
        syImage: _image,
        syImagePushed,
        ...rest
      } = (location.state ?? {}) as Record<string, unknown>;
      if (syImagePushed) navigate(-1);
      else navigate(here, { replace: true, state: rest });
    },
  };
}
