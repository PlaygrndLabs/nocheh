import {HttpError} from '../http.js';
import {runtimeOperations,type RuntimeAdapter,type RuntimeOperation} from '../runtime.js';
import {chats,isChatApp,type ChatApp,type ChatDirectory} from '../chats.js';

/*
 * Every chat app's front door behind one adapter. Each app has its own front door service (Telegram's is nocheh-telegram)
 * that knows that app's ids and sends. Storage names a chat by its Nocheh id and asks here where it is: a group or topic
 * lives in one app; a person's private chat may have a door in several (the same person linked there), and a reply goes
 * back through the door its message came in. A call names its app in `app` (Telegram when absent); the front door gets
 * the call without it.
 */

/** Where a Nocheh chat or topic is in one app now: the app, its current chat id there and the topic, a number as
 *  Telegram writes a message_thread_id. */
export interface ChatTarget {app: ChatApp; chat_id: string; topic?: number}
/** The chat's current id and topic in `app` (its home app when absent), or null for an unknown chat, one with no door in
 *  that app, or a topic key that app could not have given. */
export function chatAddress(chat: string | null | undefined, app?: ChatApp, directory: ChatDirectory = chats()): ChatTarget | null {
  const address = directory.appIds(chat, app);
  if (!address) return null;
  if (address.topic === null) return {app: address.app, chat_id: address.chat};
  const topic = Number(address.topic);
  return Number.isSafeInteger(topic) && topic > 0 && String(topic) === address.topic ? {app: address.app, chat_id: address.chat, topic} : null;
}
/** The same, for a send that must not go anywhere else: an unknown chat, or one with no door in that app, refuses it. */
export function chatTarget(chat: string | null | undefined, app?: ChatApp, directory: ChatDirectory = chats()): ChatTarget {
  const target = chatAddress(chat, app, directory);
  if (!target) throw new HttpError(409, 'chat_not_found');
  return target;
}

/** The front doors of the apps Nocheh is connected to, as one adapter: each call goes to the door of the app its input
 * names, without that name. An app with no door here refuses the call (a WhatsApp door is added in its own step). */
export function frontDoors(doors: Partial<Record<ChatApp, RuntimeAdapter>>): RuntimeAdapter {
  const offered = (operation: RuntimeOperation) => Object.values(doors).some(door => door?.capabilities[operation]);
  return {
    id: Object.keys(doors).sort().join('+') || 'none',
    capabilities: Object.freeze(Object.fromEntries(runtimeOperations.map(op => [op, offered(op)]))) as Record<RuntimeOperation, boolean>,
    async call(operation, input, timeout) {
      const {app = 'telegram', ...rest} = input as {app?: unknown} & Record<string, unknown>;
      const door = isChatApp(app) ? doors[app] : undefined;
      if (!door) throw new HttpError(409, 'front_door_unavailable');
      if (!door.capabilities[operation]) throw new HttpError(409, 'runtime_capability_unavailable');
      return door.call(operation, rest, timeout);
    },
  };
}
