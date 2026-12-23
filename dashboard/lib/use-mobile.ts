/** Whether the screen is narrow enough that the side menu opens over the page instead of standing beside it. */
import {useSyncExternalStore} from 'react';

const query = matchMedia('(max-width: 1023px)');
const subscribe = (listener: () => void) => {
  query.addEventListener('change', listener);
  return () => query.removeEventListener('change', listener);
};

export const useIsMobile = (): boolean => useSyncExternalStore(subscribe, () => query.matches);
