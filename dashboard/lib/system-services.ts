/** Pure reading of `GET /monitoring`: the services that make up Nocheh, each under what it is a part of. */
import type {Tone} from '../ui/status';
import {
  ago,
  dateTime,
  readable,
  serviceName,
  servicePurpose,
  serviceState,
  telegramReason,
  telegramStates,
  whatsappReason,
  whatsappStates,
} from './system-format';

const groups = [
  {id: 'apps', name: 'Chat apps', purpose: 'Receive and send messages'},
  {id: 'assistant', name: 'Assistant', purpose: 'Replies, reads files, uses tools'},
  {id: 'memory', name: 'Long-term memory', purpose: 'Remembers people and facts'},
  {id: 'work', name: 'Background work', purpose: 'Imports, tools and waiting work'},
  {id: 'nocheh', name: 'Nocheh itself', purpose: 'Messages, settings and this page'},
] as const;

/** What each service is a part of, in the order they show, with its name there when the full one repeats the group's. */
const places: Record<string, [group: (typeof groups)[number]['id'], name?: string]> = {
  'nocheh-telegram': ['apps'],
  'nocheh-whatsapp': ['apps'],
  'nocheh-miniapp': ['apps'],
  'nocheh-tunnel': ['apps'],
  hermes: ['assistant', 'Main service'],
  'hermes-agent-sb': ['assistant'],
  'nocheh-reader': ['assistant'],
  'nocheh-machines': ['assistant'],
  'honcho-api': ['memory', 'Main service'],
  'honcho-deriver': ['memory', 'Learning'],
  'honcho-postgres': ['memory', 'Database'],
  'honcho-redis': ['memory', 'Cache'],
  'honcho-provider-gateway': ['memory', 'Model access'],
  'honcho-cli': ['memory'],
  'inngest-server': ['work', 'Scheduler'],
  'inngest-redis': ['work', 'Queue'],
  'nocheh-executor': ['work'],
  'nocheh-app': ['nocheh'],
  'nocheh-db': ['nocheh'],
  'nocheh-security': ['nocheh'],
  'nocheh-dashboard': ['nocheh'],
  'pgweb-archive': ['nocheh'],
};
const order = Object.keys(places);

/** One service. `on` is false for one that is switched off, which is no problem. */
export type ServicePart = {id: string; name: string; detail: string; state: string; tone: Tone; on: boolean};
/** What some services make together; its state is that of the part that is worst off. */
export type ServiceGroup = {
  id: string;
  name: string;
  detail: string;
  state: string;
  tone: Tone;
  /** The parts that need a look. */
  trouble: string[];
  parts: ServicePart[];
};
/** `GET /runtime`: what the agent says about itself. */
type Agent = {data: any; error: string};

const line = (...words: unknown[]) => words.filter(Boolean).join(' · ');

/** What the app or the worker inside a running service says: a container can run while its work does not. */
function says(service: string, m: any, agent: Agent): Partial<ServicePart> | null {
  const status = m.runtime?.status ?? {};
  const app = (known: Record<string, {label: string; tone: Tone}>, state: string, detail: string) => ({
    state: known[state]?.label ?? (readable(state) || 'Unknown'),
    tone: known[state]?.tone ?? 'neutral',
    ...(detail && {detail}),
  });
  const worker = (state: string | undefined) =>
    !state || ['ready', 'connected', 'running'].includes(state)
      ? null
      : {state: readable(state).replace(/^./, c => c.toUpperCase()), tone: 'warn' as Tone};
  switch (service) {
    case 'nocheh-telegram': {
      if (!m.telegram_enabled) return {on: false, detail: 'Nocheh doesn’t receive or answer Telegram messages'};
      const bot = status.telegram_details ?? {};
      return app(
        telegramStates,
        status.telegram,
        line(
          bot.bot_username && '@' + bot.bot_username,
          telegramReason(bot.error_code) || (bot.last_poll_at && `Last checked for messages ${ago(bot.last_poll_at)}`),
          // Messages marked off the record are never kept; only their number since the bot started shows (ADR-0404).
          bot.off_record_skipped && `${bot.off_record_skipped} off the record, skipped since start`,
        ),
      );
    }
    case 'nocheh-whatsapp': {
      if (!m.whatsapp_enabled) return {on: false, detail: 'Nocheh doesn’t receive or answer WhatsApp messages'};
      const link = status.whatsapp_details ?? {};
      return app(
        whatsappStates,
        status.whatsapp,
        line(
          link.account_name,
          whatsappReason(link.error_code) ||
            (status.whatsapp === 'paused' && link.retry_at
              ? `Tries again at ${dateTime(link.retry_at)}`
              : link.last_message_at && `Last message ${ago(link.last_message_at)}`),
        ),
      );
    }
    case 'hermes': {
      if (!agent.data) return agent.error ? {state: 'Unknown', tone: 'warn'} : null;
      const now = agent.data.status;
      const detail = line(
        agent.data.agent?.name && `Agent: ${agent.data.agent.name}`,
        now?.model && `Model: ${now.model}`,
      );
      return {...(!now?.ok && {state: 'Not answering', tone: 'bad'}), ...(detail && {detail})};
    }
    case 'nocheh-app':
      return worker(m.application?.workers?.capture);
    case 'inngest-server':
      return worker(m.application?.workers?.workflows);
  }
  return null;
}

/** Every service under what it is a part of; null when Docker couldn't be asked. One with no known place is Nocheh's. */
export function serviceTree(m: any, agent: Agent): ServiceGroup[] | null {
  if (!Array.isArray(m?.services)) return null;
  const rank = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length);
  const parts = (m.services as any[]).map(row => {
    const {label, tone} = serviceState(row.state);
    const part: ServicePart = {
      id: row.service,
      name: places[row.service]?.[1] ?? serviceName(row),
      detail: servicePurpose(row),
      state: label,
      tone,
      on: row.state !== 'optional-stopped',
      ...(row.state === 'running' && says(row.service, m, agent)),
    };
    return part.on ? part : {...part, state: 'Off', tone: 'neutral' as Tone};
  });
  parts.sort((a, b) => Number(b.on) - Number(a.on) || rank(a.id) - rank(b.id));
  return groups.flatMap(({id, name, purpose}) => {
    const own = parts.filter(part => (places[part.id]?.[0] ?? 'nocheh') === id);
    if (!own.length) return [];
    const on = own.filter(part => part.on);
    const trouble = on.filter(part => part.tone === 'bad' || part.tone === 'warn');
    const shown = trouble.find(part => part.tone === 'bad') ?? trouble[0] ?? on.find(part => part.tone !== 'good');
    return {
      id,
      name,
      detail: purpose,
      state: trouble.length > 1 ? `${trouble.length} need a look` : (shown?.state ?? (on.length ? 'Running' : 'Off')),
      tone: shown?.tone ?? (on.length ? 'good' : 'neutral'),
      trouble: trouble.map(part => part.id),
      parts: own,
    };
  });
}
