/** The question before a step that would drop unsaved edits. */
import {useCallback, useEffect, useRef} from 'react';
import {useFeedback} from './overlay';

/** The part of the Navigation API used here; a browser without it moves on without asking, as every link did before. */
type NavigateEvent = Event & {
  hashChange: boolean;
  navigationType: string;
  destination: {url: string; key: string};
};
type Navigation = EventTarget & {traverseTo: (key: string) => unknown};

/**
 * Asks once, while there are unsaved edits, before a step to an address that `drops` them: a link, the search or the
 * browser's Back. The answer is a function that asks the same before a step of the form's own, such as closing it.
 */
export function useLeaveQuestion({
  unsaved,
  drops,
  body,
  onLeave,
}: {
  unsaved: boolean;
  /** Whether the edits are gone at this address, given as its part from # on. */
  drops: (hash: string) => boolean;
  body: () => string;
  onLeave?: () => void;
}): (go: () => void) => void {
  const {confirm} = useFeedback();
  const latest = useRef({drops, body, onLeave});
  latest.current = {drops, body, onLeave};
  const agreed = useRef(false);
  const leave = useCallback(
    (go: () => void) => {
      if (!unsaved || agreed.current) return go();
      void confirm({
        title: 'Leave without saving?',
        body: latest.current.body(),
        confirm: 'Leave without saving',
        danger: true,
      }).then(yes => {
        if (!yes) return;
        agreed.current = true;
        latest.current.onLeave?.();
        go();
      });
    },
    [unsaved, confirm],
  );
  useEffect(() => {
    agreed.current = false;
    const navigation = (window as {navigation?: Navigation}).navigation;
    if (!unsaved || !navigation) return;
    const ask = (happened: Event) => {
      const event = happened as NavigateEvent;
      const {url, key} = event.destination;
      if (agreed.current || !event.cancelable || !event.hashChange || !latest.current.drops(new URL(url).hash)) return;
      event.preventDefault();
      leave(() => {
        if (event.navigationType === 'traverse') navigation.traverseTo(key);
        else location.assign(url);
      });
    };
    navigation.addEventListener('navigate', ask);
    return () => navigation.removeEventListener('navigate', ask);
  }, [unsaved, leave]);
  return leave;
}
