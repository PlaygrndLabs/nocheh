/**
 * The light or dark look of the two phone apps: the owner's mini app and the members' app. Light unless this phone
 * chose otherwise; "Match Telegram" follows the theme Telegram opened the app with. Each app keeps the choice in its
 * own storage; this file only applies it and tells Telegram which colours to draw around the page.
 */
export type Look = 'light' | 'dark' | 'telegram';

export const looks: readonly Look[] = ['light', 'dark', 'telegram'];
export const lookNames: Record<Look, string> = {light: 'Light', dark: 'Dark', telegram: 'Match Telegram'};

/** A saved choice, or light when nothing valid was saved. */
export const toLook = (value: unknown): Look => (value === 'dark' || value === 'telegram' ? value : 'light');

/** The page and bar colours tailwind.css draws (--bg and --surface), as the hex colours Telegram takes. */
const colours = {light: {page: '#fafafd', bar: '#ffffff'}, dark: {page: '#070b1b', bar: '#0f1326'}};

/** Whether Telegram's own background is a dark one; without it, whether the device is in dark mode. */
function telegramIsDark(background: string | null): boolean {
  const match = (background ?? '').match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  return match
    ? 0.2126 * parseInt(match[1]!, 16) + 0.7152 * parseInt(match[2]!, 16) + 0.0722 * parseInt(match[3]!, 16) < 128
    : matchMedia('(prefers-color-scheme: dark)').matches;
}

/** Draws the page in the chosen look and has Telegram colour its header and the bars around the page to match. */
export function applyLook(
  look: Look,
  telegramBackground: string | null,
  tell: (
    type: 'web_app_set_header_color' | 'web_app_set_background_color' | 'web_app_set_bottom_bar_color',
    data: {color: string},
  ) => void,
) {
  const dark = look === 'dark' || (look === 'telegram' && telegramIsDark(telegramBackground));
  document.documentElement.classList.toggle('dark', dark);
  const {page, bar} = colours[dark ? 'dark' : 'light'];
  tell('web_app_set_header_color', {color: page});
  tell('web_app_set_background_color', {color: page});
  tell('web_app_set_bottom_bar_color', {color: bar});
}
