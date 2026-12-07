/** Styles a mirror copies so its text wraps exactly like the textarea's. */
const MIRRORED = [
  "boxSizing",
  "width",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "borderTopWidth",
  "borderRightWidth",
  "borderBottomWidth",
  "borderLeftWidth",
  "borderStyle",
  "fontFamily",
  "fontSize",
  "fontStyle",
  "fontVariant",
  "fontWeight",
  "fontStretch",
  "letterSpacing",
  "lineHeight",
  "textTransform",
  "textIndent",
  "wordSpacing",
  "tabSize",
] as const;

/**
 * Where the character at `index` sits in a textarea, from its border box's top left, ignoring
 * scrolling: measured on a hidden copy of its text that wraps the same way.
 */
export function caretOffset(
  el: HTMLTextAreaElement,
  index: number,
): { left: number; top: number; height: number } {
  const style = getComputedStyle(el);
  const mirror = document.createElement("div");
  for (const key of MIRRORED) mirror.style[key] = style[key];
  Object.assign(mirror.style, {
    position: "absolute",
    visibility: "hidden",
    top: "0",
    left: "-9999px",
    whiteSpace: "pre-wrap",
    overflowWrap: "break-word",
    overflow: "hidden",
  });
  mirror.textContent = el.value.slice(0, index);
  const lineHeight = Number.parseFloat(style.lineHeight);
  const height = Number.isFinite(lineHeight) ? lineHeight : Number.parseFloat(style.fontSize) * 1.2;
  // A line-high mark: an empty line or the end of the text still has somewhere to measure.
  const mark = document.createElement("span");
  Object.assign(mark.style, {
    display: "inline-block",
    width: "0",
    height: `${height}px`,
    verticalAlign: "top",
  });
  mirror.appendChild(mark);
  document.body.appendChild(mirror);
  const out = { left: mark.offsetLeft, top: mark.offsetTop, height };
  mirror.remove();
  return out;
}
