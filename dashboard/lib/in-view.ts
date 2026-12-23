import * as React from 'react';

/**
 * For a row of choices that scrolls sideways on a phone: brings the chosen one into sight when the page opens on it
 * and after it changes. Only the row moves, never the page. The choices are watched too: some, and their numbers, load
 * late and push the chosen one aside.
 */
export function useChosenInView(chosen: string | null, choices: {count?: number | null}[]) {
  const drawn = choices.map(choice => choice.count ?? '').join();
  const row = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const element = row.current;
    const item = element?.querySelector('[data-state=on], [data-state=active]');
    if (!element || !item || element.scrollWidth <= element.clientWidth) return;
    const box = element.getBoundingClientRect();
    const at = item.getBoundingClientRect();
    if (at.left < box.left || at.right > box.right)
      element.scrollLeft += at.left - box.left - (box.width - at.width) / 2;
  }, [chosen, drawn]);
  return row;
}
