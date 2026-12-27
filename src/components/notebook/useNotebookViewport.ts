import { useLayoutEffect, useRef } from 'react';
import { EditorView } from '@codemirror/view';

interface Viewport {
  scrollTop: number;
  cell: HTMLElement | null;
  cursorTop: number | null;
  restoreFocus: boolean;
}

function cursorOffset(scroller: HTMLElement, view: EditorView) {
  const selection = view.state.selection.main;
  const rect = view.coordsAtPos(selection.head, selection.assoc || 1);
  return rect ? rect.top - scroller.getBoundingClientRect().top : null;
}

export function useNotebookViewport(active: boolean) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const saved = useRef<Viewport | null>(null);
  const lastFocus = useRef<EventTarget | null>(null);

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!active || !scroller) return;

    // Clicking a tab can blur CodeMirror before React hides the notebook.
    const rememberFocus = (event: FocusEvent) => { lastFocus.current = event.target; };
    scroller.addEventListener('focusin', rememberFocus);

    const previous = saved.current;
    let frame = 0;
    if (previous) {
      saved.current = null;
      scroller.scrollTop = previous.scrollTop;
      const { cell, cursorTop, restoreFocus } = previous;
      const editor = cell?.querySelector<HTMLElement>('.cm-content');
      if (cursorTop !== null && editor && scroller.contains(editor) && editor.clientHeight) {
        const view = EditorView.findFromDOM(editor);
        if (view) {
          if (restoreFocus) view.focus();
          // Outputs above the caret can change height while the tab is hidden.
          const align = () => {
            if (!scroller.contains(editor)) return;
            const offset = cursorOffset(scroller, view);
            if (offset !== null) scroller.scrollTop += offset - cursorTop;
          };
          align();
          frame = requestAnimationFrame(align);
        }
      }
    }

    // Layout cleanup runs before the parent tab switches to display: none.
    return () => {
      cancelAnimationFrame(frame);
      scroller.removeEventListener('focusin', rememberFocus);
      const cell = scroller.querySelector<HTMLElement>('.notebook-cell--active');
      const editor = cell?.querySelector<HTMLElement>('.cm-content');
      const view = editor?.clientHeight ? EditorView.findFromDOM(editor) : null;
      const top = view ? cursorOffset(scroller, view) : null;
      saved.current = {
        scrollTop: scroller.scrollTop,
        cell,
        // Preserve the reading position when the user scrolled away from the caret.
        cursorTop: top !== null && top >= 0 && top < scroller.clientHeight ? top : null,
        restoreFocus: editor === lastFocus.current,
      };
    };
  }, [active]);

  return scrollRef;
}
