import {
  forwardRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type TextareaHTMLAttributes
} from "react";

// Adaptive textarea that starts at 1 row, grows smoothly with content up to an
// upper bound (responsive to viewport height), and switches cleanly to internal
// scrolling past that cap without scrollbar flicker.

type Props = TextareaHTMLAttributes<HTMLTextAreaElement> & {
  /** Upper bound in pixels (also capped at maxViewportRatio * innerHeight). */
  maxHeight?: number;
  /** Fraction of viewport height to cap at on shorter screens/phones (default 0.32). */
  maxViewportRatio?: number;
};

export const AutoGrowTextarea = forwardRef<HTMLTextAreaElement, Props>(function AutoGrowTextarea(
  { maxHeight = 200, maxViewportRatio = 0.32, value, style, ...rest },
  forwardedRef
) {
  const innerRef = useRef<HTMLTextAreaElement | null>(null);

  const setRef = useCallback(
    (node: HTMLTextAreaElement | null) => {
      innerRef.current = node;
      if (typeof forwardedRef === "function") forwardedRef(node);
      else if (forwardedRef) forwardedRef.current = node;
    },
    [forwardedRef]
  );

  const syncHeight = useCallback(() => {
    const el = innerRef.current;
    if (!el) return;
    const vhCap = typeof window !== "undefined" && window.innerHeight > 0
      ? Math.max(88, Math.round(window.innerHeight * maxViewportRatio))
      : maxHeight;
    const cap = Math.min(maxHeight, vhCap);
    el.style.height = "auto";
    const sh = el.scrollHeight;
    if (sh > 0) {
      if (sh > cap) {
        el.style.height = `${cap}px`;
        el.style.overflowY = "auto";
      } else {
        el.style.height = `${sh}px`;
        el.style.overflowY = "hidden";
      }
    } else {
      el.style.overflowY = "hidden";
    }
  }, [maxHeight, maxViewportRatio]);

  useLayoutEffect(() => {
    syncHeight();
  }, [value, syncHeight]);

  // Reflow when width changes (e.g. resizing the side column or rotating phone).
  useEffect(() => {
    const el = innerRef.current;
    if (!el) return;
    const onWinResize = () => syncHeight();
    window.addEventListener("resize", onWinResize);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      let lastW = el.clientWidth;
      ro = new ResizeObserver(() => {
        if (el.clientWidth !== lastW) {
          lastW = el.clientWidth;
          syncHeight();
        }
      });
      ro.observe(el);
    }
    return () => {
      window.removeEventListener("resize", onWinResize);
      ro?.disconnect();
    };
  }, [syncHeight]);

  return (
    <textarea
      {...rest}
      ref={setRef}
      rows={1}
      value={value}
      style={{ ...style, maxHeight: `${maxHeight}px` }}
    />
  );
});
