let lockCount = 0;
let prevHtmlOverflow = "";
let prevBodyOverflow = "";
let prevBodyPaddingRight = "";

/**
 * Reference-counted scroll lock for fullscreen loaders, drawers, and modals.
 * Locks both <html> and <body> so background scrolling stops completely while
 * compensating for scrollbar width to avoid horizontal layout shift.
 */
export function acquireScrollLock(): () => void {
  if (typeof document === "undefined" || typeof window === "undefined") {
    return () => {};
  }

  const html = document.documentElement;
  const body = document.body;

  if (lockCount === 0) {
    prevHtmlOverflow = html.style.overflow;
    prevBodyOverflow = body.style.overflow;
    prevBodyPaddingRight = body.style.paddingRight;

    const scrollbarWidth = window.innerWidth - html.clientWidth;
    if (scrollbarWidth > 0) {
      const computedPadRight = parseFloat(window.getComputedStyle(body).paddingRight || "0") || 0;
      body.style.paddingRight = `${computedPadRight + scrollbarWidth}px`;
    }

    html.style.overflow = "hidden";
    body.style.overflow = "hidden";
  }

  lockCount += 1;

  let released = false;
  return () => {
    if (released) return;
    released = true;
    lockCount = Math.max(0, lockCount - 1);
    if (lockCount === 0) {
      html.style.overflow = prevHtmlOverflow;
      body.style.overflow = prevBodyOverflow;
      body.style.paddingRight = prevBodyPaddingRight;
    }
  };
}
