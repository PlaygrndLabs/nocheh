/** What the two phone apps tell the Telegram they are open in: the owner's mini app and the members' app. */
const telegramWeb = ['https://web.telegram.org', 'https://webk.telegram.org', 'https://webz.telegram.org'];
type TelegramEvent =
  | 'web_app_ready'
  | 'web_app_expand'
  | 'web_app_close'
  | 'web_app_open_tg_link'
  | 'web_app_setup_swipe_behavior'
  | 'web_app_set_header_color'
  | 'web_app_set_background_color'
  | 'web_app_set_bottom_bar_color';

/** Tells Telegram something: that the page is ready, to take the full height, to close the app, that a swipe down is the
 * page's own, or which colours to draw around the page. */
export function telegramEvent(type: TelegramEvent, data: Record<string, string | boolean> = {}) {
  try {
    const proxy = (window as any).TelegramWebviewProxy;
    if (proxy?.postEvent) proxy.postEvent(type, JSON.stringify(data));
    else if (window.parent !== window) {
      const web = telegramWeb.find(origin => document.referrer.startsWith(origin + '/')) ?? 'https://web.telegram.org';
      window.parent.postMessage(JSON.stringify({eventType: type, eventData: data}), web);
    }
  } catch {}
}

/** Opens a t.me address, such as a message's, in Telegram itself; in a browser it would only offer to do that. */
export function openInTelegram(address: string) {
  const {pathname, search} = new URL(address);
  telegramEvent('web_app_open_tg_link', {path_full: pathname + search});
}
