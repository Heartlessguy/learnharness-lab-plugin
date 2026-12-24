/** Plain elements with text content only: nothing from a lab or a model is ever parsed as HTML. */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className.split(" ").map(c => `lhlab-${c}`).join(" ");
  node.append(...children);
  return node;
}
/** A signal for the widgets of one drawing: drawing again or leaving the screen releases them. */
export function redrawer(root: HTMLElement, signal: AbortSignal, draw: (signal: AbortSignal) => void): () => void {
  let drawing: AbortController | undefined;
  signal.addEventListener("abort", () => drawing?.abort(), { once: true });
  return () => {
    if (signal.aborted) return;
    drawing?.abort();
    drawing = new AbortController();
    root.replaceChildren();
    draw(drawing.signal);
  };
}
