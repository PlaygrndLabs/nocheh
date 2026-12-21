/**
 * Telegram's signed launch data for the members' app (ADR-0265 D2). Telegram hands it to the page in the address; the
 * page takes it and strips the address at once. It is kept, in this page's own sessionStorage key, only once the member
 * listener has accepted it, so an owner or a closed launch is never stored. The page never reads the owner page's keys.
 */
import {readBoardStart, type BoardStart} from '../../src/board-link';
import {MEMBER_APP_STORAGE_KEYS} from '../../src/member-app-wire';
import {applyLook, toLook, type Look} from '../lib/look';

/** `start`: what a group's "Open board" button asked for (ADR-0398), on the launch that button made and no later one.
 * `address`: what Telegram put in the address for a fresh launch, to hand on to the owner's own page. */
export type Launch = {data: string; fresh: boolean; theme: string | null; start: BoardStart | null; address: string};

const read = (store: () => Storage, key: string): string | null => {
  try {
    return store().getItem(key);
  } catch {
    return null;
  }
};
const write = (store: () => Storage, key: string, value: string | null) => {
  try {
    if (value === null) store().removeItem(key);
    else store().setItem(key, value);
  } catch {}
};

/** Takes the launch from the address (or this visit's kept one) and leaves the address bare. */
export function takeLaunch(): Launch {
  const hash = location.hash.replace(/^#/, '');
  const params = new URLSearchParams(hash);
  const fresh = params.get('tgWebAppData') || '';
  let theme: string | null = null;
  try {
    theme = JSON.parse(params.get('tgWebAppThemeParams') || 'null')?.bg_color ?? null;
  } catch {}
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  const data = fresh || read(() => sessionStorage, MEMBER_APP_STORAGE_KEYS.launch) || '';
  // Telegram signs the link's value into the launch; an unsigned copy in the address is not read.
  const start = fresh ? readBoardStart(new URLSearchParams(fresh).get('start_param')) : null;
  return {data, fresh: !!fresh, theme, start, address: fresh ? hash : ''};
}

/**
 * The owner opened the members' page, as a group's "Open board" button does for everyone (ADR-0398): this page shows
 * the owner nothing, and hands the launch Telegram just gave to the owner's own page, one folder up, which checks it
 * itself. Only a fresh launch is handed on; this page keeps none of it.
 */
export function openOwnerPage(launch: Launch): boolean {
  if (!launch.fresh || !launch.address) return false;
  location.replace(new URL('../', location.href).pathname + '#' + launch.address);
  return true;
}

/** Keeps the launch for this visit, once the member listener accepted it. */
export const keepLaunch = (data: string) => write(() => sessionStorage, MEMBER_APP_STORAGE_KEYS.launch, data);

/** The launch is no longer accepted (too old, or signed out): this visit forgets it. */
export const dropLaunch = () => write(() => sessionStorage, MEMBER_APP_STORAGE_KEYS.launch, null);

/** What the page remembers on this phone: the last project chosen, and the look when it isn't light. */
export type MemberUi = {project?: string; look?: Look};
export function readUi(): MemberUi {
  try {
    const value = JSON.parse(read(() => localStorage, MEMBER_APP_STORAGE_KEYS.ui) || '{}');
    return {
      ...(typeof value?.project === 'string' && /^[a-f0-9]{64}$/.test(value.project) ? {project: value.project} : {}),
      ...(toLook(value?.look) === 'light' ? {} : {look: toLook(value?.look)}),
    };
  } catch {
    return {};
  }
}
/** Saves one thing the page remembers and keeps the rest. */
export const writeUi = (ui: MemberUi) =>
  write(() => localStorage, MEMBER_APP_STORAGE_KEYS.ui, JSON.stringify({...readUi(), ...ui}));

/** Sign out, a closed app or an owner launch: forget everything this page kept, and only its own keys. */
export function forgetAll() {
  write(() => sessionStorage, MEMBER_APP_STORAGE_KEYS.launch, null);
  write(() => localStorage, MEMBER_APP_STORAGE_KEYS.ui, null);
}

const telegramWeb = ['https://web.telegram.org', 'https://webk.telegram.org', 'https://webz.telegram.org'];
type TelegramEvent =
  | 'web_app_ready'
  | 'web_app_expand'
  | 'web_app_close'
  | 'web_app_set_header_color'
  | 'web_app_set_background_color'
  | 'web_app_set_bottom_bar_color';
/** Tells Telegram something: that the page is ready, to take the full height, to close the app, or which colours to
 * draw around the page. */
export function telegramEvent(type: TelegramEvent, data: Record<string, string> = {}) {
  try {
    const proxy = (window as any).TelegramWebviewProxy;
    if (proxy?.postEvent) proxy.postEvent(type, JSON.stringify(data));
    else if (window.parent !== window) {
      const web = telegramWeb.find(origin => document.referrer.startsWith(origin + '/')) ?? 'https://web.telegram.org';
      window.parent.postMessage(JSON.stringify({eventType: type, eventData: data}), web);
    }
  } catch {}
}

/** Telegram's own background colour, as this launch gave it; "Match Telegram" follows it. */
let telegramBackground: string | null = null;
/** The look chosen on this phone: light until the member picks dark or Telegram's own. */
export const savedLook = (): Look => readUi().look ?? 'light';
/** The members' app's page colour, for Telegram's bars around it (--background of .member in tailwind.css, ADR-0454). */
const memberColours = {light: {page: '#ffffff', bar: '#ffffff'}, dark: {page: '#0a0a0a', bar: '#0a0a0a'}};
/** Draws the page in the saved look, the members' app's own; `background` is Telegram's own, from a fresh launch. */
export function showLook(background?: string | null) {
  if (background !== undefined) telegramBackground = background;
  document.documentElement.classList.add('member');
  applyLook(savedLook(), telegramBackground, telegramEvent, memberColours);
}
/** Keeps the member's choice of look on this phone and shows it at once. */
export function chooseLook(look: Look) {
  writeUi({look});
  showLook();
}
