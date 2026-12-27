// Off-screen outputs use estimated heights until they approach the viewport.
// Measure again during the jump so their layout changes don't move the destination.
export function scrollToNotebookHeading(row: HTMLElement, line: number) {
  const scroller = row.closest<HTMLElement>('.notebook-scroll');
  const spacer = scroller?.querySelector<HTMLElement>(':scope > .notebook-scroll-spacer');
  if (!scroller || !spacer) return;

  const start = scroller.scrollTop;
  const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 220;
  const started = performance.now();
  const controller = new AbortController();
  let frame: number;
  let settled = 0;
  function cancel() {
    cancelAnimationFrame(frame);
    controller.abort();
  }
  for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
    window.addEventListener(event, cancel, { signal: controller.signal, passive: true, capture: true });
  }

  const align = (now: number) => {
    if (!row.isConnected || row.hidden || !scroller.clientHeight) return cancel();
    const target = row.querySelector(`.nb-markdown-rendered > .nb-heading-line-${line}`) ?? row;
    // Both rectangles are in viewport pixels, even when notebook zoom is enabled.
    const top = target.getBoundingClientRect().top;
    const delta = top - scroller.getBoundingClientRect().top - scroller.clientTop;
    const remaining = spacer.getBoundingClientRect().top - top;
    const progress = duration ? Math.min(1, Math.max(0, now - started) / duration) : 1;
    const end = scroller.scrollTop + delta;
    // Allow even the last heading to reach the top, outside the zoomed content.
    spacer.style.height = Math.max(0, Math.ceil(scroller.clientHeight - remaining)) + 'px';
    scroller.scrollTop = end + (start - end) * (1 - progress) ** 3;
    settled = progress === 1 && Math.abs(delta) < 1 ? settled + 1 : 0;
    if (settled >= 4 || now - started > duration + 500) return cancel();
    frame = requestAnimationFrame(align);
  };
  frame = requestAnimationFrame(align);
  return cancel;
}
