/**
 * Dragging a line to another place in its list, or into another list (ADR-0525). Hold a line's handle: a copy of the
 * line follows the finger or the mouse, the other lines make room where it would go, and the page scrolls by itself near
 * its top and bottom. The arrow keys on a handle move its line one place; Escape gives a drag up.
 *
 * A list is an element with `data-lines` and a name of its own; each line in it has `lineProps`. Lines of one `run`
 * stand together, such as those of one project on a board of every project, and a line stays in its run. An element with
 * `data-under` goes with the line above it.
 */
import * as React from 'react';
import {GripVertical} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {cn} from '../lib/utils';

/** What a line carries for the drag to find it. */
export const lineProps = (id: string, run = '') => ({'data-line': id, 'data-run': run});

/**
 * Where a line was put: the list, and the lines of its own run directly below and above it there. A list the line was
 * the first of its run in has neither.
 */
export type Spot = {list: string; before?: string; after?: string};
/** How near the top or bottom of the page the pointer scrolls it, and by how much a frame at most. */
const EDGE = 72,
  SPEED = 14;
/** Less than this is a tap. */
const TAP = 5;

const scrollerOf = (element: Element): Element => {
  for (let at = element.parentElement; at; at = at.parentElement)
    if (/auto|scroll/.test(getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight) return at;
  return document.scrollingElement ?? document.documentElement;
};
const heightOf = (items: HTMLElement[]) => items.reduce((sum, item) => sum + item.getBoundingClientRect().height, 0);
/** A copy of a line to carry. A table's row keeps its columns only inside a table, so it is carried by its first cell. */
function copyOf(line: HTMLElement): HTMLElement {
  const box = line.getBoundingClientRect();
  const from = line instanceof HTMLTableRowElement ? line.cells[0]! : line;
  const ghost = document.createElement('div');
  for (const child of from.cloneNode(true).childNodes) ghost.append(child.cloneNode(true));
  ghost.className = cn(
    from.className,
    'pointer-events-none fixed z-50 rounded-lg border bg-card text-foreground opacity-95 shadow-lg',
  );
  for (const named of ghost.querySelectorAll('[id]')) named.removeAttribute('id');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.inert = true;
  Object.assign(ghost.style, {
    left: box.left + 'px',
    top: box.top + 'px',
    width: Math.min(box.width, line === from ? box.width : 480) + 'px',
    maxWidth: 'none',
    height: box.height + 'px',
  });
  return ghost;
}

export function useDragLines<T extends HTMLElement>({
  into,
  runs = [],
  onDrop,
}: {
  /** Whether a line may go into another list. Without this a line stays in its own. */
  into?: (id: string, list: string) => boolean;
  /** The runs in the order they stand in a list, for a line that is the first of its run there. */
  runs?: string[];
  onDrop: (id: string, spot: Spot) => void;
}) {
  const root = React.useRef<T>(null);
  const latest = React.useRef({into, runs, onDrop});
  latest.current = {into, runs, onDrop};
  /** Set while a drag runs, and until the click that ends it has passed: that click is no tap. */
  const held = React.useRef(false);

  const find = (id: string) => root.current?.querySelector<HTMLElement>(`[data-line="${CSS.escape(id)}"]`) ?? null;
  const lists = () => [...(root.current?.querySelectorAll<HTMLElement>('[data-lines]') ?? [])];
  const linesOf = (list: HTMLElement) => [...list.querySelectorAll<HTMLElement>(':scope > [data-line]')];
  /** A line with what goes with it, such as the unfolded subtasks of a task. */
  const blockOf = (line: HTMLElement) => {
    const block = [line];
    for (
      let at = line.nextElementSibling;
      at instanceof HTMLElement && 'under' in at.dataset;
      at = at.nextElementSibling
    )
      block.push(at);
    return block;
  };
  /** The first and the last place a line may take among the other lines of a list. */
  const range = (run: string, others: HTMLElement[]): [number, number] => {
    const same = others.flatMap((line, index) => (line.dataset.run === run ? [index] : []));
    if (same.length) return [same[0]!, same.at(-1)! + 1];
    const {runs} = latest.current;
    const before = others.filter(line => runs.indexOf(line.dataset.run!) < runs.indexOf(run)).length;
    return [before, before];
  };

  const spotAt = (list: HTMLElement, run: string, others: HTMLElement[], index: number): Spot => {
    const near = (line: HTMLElement | undefined) => (line?.dataset.run === run ? line.dataset.line : undefined);
    return {list: list.dataset.lines!, before: near(others[index]), after: near(others[index - 1])};
  };

  /** Moves a line by so many places in its list, as far as its run goes; whether it moved. */
  const step = (id: string, by: number): boolean => {
    const line = find(id),
      list = line?.closest<HTMLElement>('[data-lines]');
    if (!line || !list) return false;
    const lines = linesOf(list),
      others = lines.filter(item => item !== line),
      from = lines.indexOf(line),
      run = line.dataset.run!;
    const [first, last] = range(run, others);
    const to = Math.max(first, Math.min(last, from + by));
    if (to === from) return false;
    latest.current.onDrop(id, spotAt(list, run, others, to));
    return true;
  };

  const hold = (event: React.PointerEvent<HTMLElement>, id: string) => {
    held.current = false;
    const line = find(id),
      home = line?.closest<HTMLElement>('[data-lines]');
    if (event.button || !line || !home) return;
    // Else a mouse would mark the words it passes.
    event.preventDefault();
    const handle = event.currentTarget;
    handle.focus({preventScroll: true});
    handle.setPointerCapture(event.pointerId);
    const {clientX, clientY} = event,
      run = line.dataset.run!,
      scroller = scrollerOf(line),
      own = blockOf(line),
      size = heightOf(own);
    let pointer = clientY,
      ghost: HTMLElement | null = null,
      frame = 0,
      spot: Spot | null = null,
      over: Element | null = null,
      grown: HTMLElement | null = null;
    /** What stands aside, and by how much. */
    const moved = new Map<HTMLElement, number>();
    const mark = (card: Element | null) => {
      if (card === over) return;
      over?.removeAttribute('data-over');
      over = card;
      over?.setAttribute('data-over', '');
    };
    /** Opens a gap for the line at its place in a list, and closes the one there was. */
    const part = (list: HTMLElement, others: HTMLElement[], index: number) => {
      const next = new Map<HTMLElement, number>();
      const from = list === home ? linesOf(home).indexOf(line) : -1;
      if (from >= 0) {
        // The line itself, faded, takes the place of those that stand aside for it.
        const passed = others.slice(Math.min(from, index), Math.max(from, index)).flatMap(blockOf),
          way = index > from ? 1 : -1;
        for (const item of passed) next.set(item, -way * size);
        if (passed.length) for (const item of own) next.set(item, way * heightOf(passed));
      } else {
        // Above a line of its own run; else after the line above, before what names the next run.
        const below = others[index],
          above = others[index - 1];
        let at =
          below?.dataset.run === run
            ? below
            : above
              ? blockOf(above).at(-1)!.nextElementSibling
              : list.firstElementChild;
        for (; at instanceof HTMLElement; at = at.nextElementSibling) next.set(at, size);
      }
      if (grown) grown.style.paddingBottom = '';
      grown = from < 0 ? list : null;
      if (grown) grown.style.paddingBottom = size + 'px';
      for (const item of new Set([...moved.keys(), ...next.keys()])) {
        const by = next.get(item) ?? 0;
        if (by === (moved.get(item) ?? 0)) continue;
        moved.set(item, by);
        item.style.transition = 'transform 150ms';
        item.style.transform = by ? `translateY(${by}px)` : '';
      }
    };
    const aim = () => {
      // Everything is measured where it stands without the gap, so opening one never changes what is aimed at.
      const gap = grown?.getBoundingClientRect().top ?? Infinity;
      const rest = (y: number) => (y > gap ? y - size : y);
      const {into} = latest.current;
      const near = lists()
        .filter(list => list === home || into)
        .map(list => {
          const card = list.closest('section') ?? list,
            box = card.getBoundingClientRect();
          return {list, card, off: Math.max(rest(box.top) - pointer, pointer - rest(box.bottom), 0)};
        })
        .sort((a, b) => a.off - b.off)[0];
      if (!near) return;
      // Over a list it may not enter it goes back to its place, never into the next list beside that one.
      if (near.list !== home && !into!(id, near.list.dataset.lines!)) {
        spot = null;
        mark(null);
        const lines = linesOf(home);
        return part(
          home,
          lines.filter(item => item !== line),
          lines.indexOf(line),
        );
      }
      const lines = linesOf(near.list),
        others = lines.filter(item => item !== line);
      const [first, last] = range(run, others);
      const start =
        rest(near.list.getBoundingClientRect().top) - ((near.list.firstElementChild as HTMLElement)?.offsetTop ?? 0);
      const passed = others.filter(item => start + item.offsetTop + item.offsetHeight / 2 < pointer).length;
      const index = Math.max(first, Math.min(last, passed));
      const stays = near.list === home && index === lines.indexOf(line);
      spot = stays ? null : spotAt(near.list, run, others, index);
      mark(near.list === home ? null : near.card);
      part(near.list, others, index);
    };
    const scroll = () => {
      // The page took the line away, such as when it was finished elsewhere.
      if (!line.isConnected) return end(false);
      const box = scroller === document.scrollingElement ? null : scroller.getBoundingClientRect();
      const top = Math.max(box?.top ?? 0, 0),
        bottom = Math.min(box?.bottom ?? innerHeight, innerHeight);
      const near = pointer < top + EDGE ? pointer - top - EDGE : pointer > bottom - EDGE ? pointer - bottom + EDGE : 0;
      if (near) {
        scroller.scrollTop += Math.max(-1, Math.min(1, near / EDGE)) * SPEED;
        aim();
      }
      frame = requestAnimationFrame(scroll);
    };
    const follow = (moving: PointerEvent) => {
      if (moving.pointerId !== event.pointerId) return;
      // Let go where the page did not see it, such as over another window.
      if (!moving.buttons) return end(false);
      pointer = moving.clientY;
      if (!ghost) {
        if (Math.hypot(moving.clientX - clientX, pointer - clientY) < TAP) return;
        held.current = true;
        ghost = copyOf(line);
        document.body.append(ghost);
        for (const item of own) item.style.opacity = '0.35';
        frame = requestAnimationFrame(scroll);
      }
      ghost.style.transform = `translateY(${pointer - clientY}px)`;
      aim();
    };
    const end = (drop: boolean) => {
      cancelAnimationFrame(frame);
      removeEventListener('pointermove', follow);
      removeEventListener('pointerup', leave);
      removeEventListener('pointercancel', leave);
      removeEventListener('keydown', key, true);
      ghost?.remove();
      for (const item of own) item.style.opacity = '';
      mark(null);
      if (grown) grown.style.paddingBottom = '';
      for (const item of moved.keys()) item.style.transform = item.style.transition = '';
      if (drop && ghost && spot) latest.current.onDrop(id, spot);
    };
    const leave = (last: PointerEvent) => {
      if (last.pointerId === event.pointerId) end(last.type === 'pointerup');
    };
    const key = (pressed: KeyboardEvent) => {
      if (pressed.key !== 'Escape') return;
      pressed.stopPropagation();
      end(false);
    };
    // Not on the handle: where the page puts its line elsewhere meanwhile, the handle hears nothing more.
    addEventListener('pointermove', follow);
    addEventListener('pointerup', leave);
    addEventListener('pointercancel', leave);
    addEventListener('keydown', key, true);
  };

  return {
    root,
    step,
    /** The handle of one line, `hint` shown where a mouse rests on it. A tap on it does `onTap`. */
    handle: (
      id: string,
      {label, hint, onTap, className}: {label: string; hint?: string; onTap?: () => void; className?: string},
    ) => (
      <Button
        variant="ghost"
        size="icon"
        aria-label={label}
        title={hint}
        data-handle=""
        onPointerDown={event => hold(event, id)}
        onKeyDown={event => {
          const by = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
          if (!by) return;
          event.preventDefault();
          // A line that changed place in the page has lost the focus.
          if (step(id, by)) requestAnimationFrame(() => find(id)?.querySelector<HTMLElement>('[data-handle]')?.focus());
        }}
        onClick={event => {
          // A click by the keyboard counts no presses.
          if (!held.current || !event.detail) onTap?.();
          held.current = false;
        }}
        className={cn(
          'cursor-grab touch-none text-muted-foreground select-none active:cursor-grabbing [&_svg]:pointer-events-none',
          className,
        )}
      >
        <GripVertical aria-hidden />
      </Button>
    ),
  };
}
