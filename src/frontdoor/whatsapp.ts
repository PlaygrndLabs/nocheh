import { HttpError, object } from '../http.js';
import { runtimeOperations, type RuntimeAdapter, type RuntimeOperation } from '../runtime.js';

type Options = {url: string; token: string; fetch?: typeof fetch};
/**
 * Nocheh's own WhatsApp door, the `nocheh-whatsapp` service: a linked device on a spare number. Only this adapter knows
 * its routes. It shows presence, sends replies, approved sends and refusals, reads files and leaves a group, in the
 * same operations and shapes as the Telegram door, so a turn reads the same whichever door it came in through. Cards,
 * notices, member checks and chat refreshes stay Telegram's (ADR-0331 point 7): this door declares no route for them,
 * so frontDoors refuses such a call for WhatsApp before anything is sent.
 */
export function whatsappAdapter(options: Options): RuntimeAdapter {
  const transport = options.fetch ?? fetch;
  const routes: Partial<Record<RuntimeOperation, string>> = {
    'source.file': '/internal/whatsapp/file',
    'action.execute': '/internal/whatsapp/action',
    'telegram.refusal': '/internal/whatsapp/refusal',
    'telegram.status': '/health',
    'telegram.identity': '/internal/whatsapp/identity',
    'telegram.presence': '/internal/whatsapp/presence',
    'telegram.reply': '/internal/whatsapp/reply',
    // Nocheh leaving a group someone else added it to (ADR-0253): {id, chat_id}, once by id.
    'telegram.leave': '/internal/whatsapp/leave',
  };
  return {
    id: 'whatsapp',
    capabilities: Object.freeze(Object.fromEntries(runtimeOperations.map(op => [op, !!routes[op]]))) as Record<RuntimeOperation, boolean>,
    async call(operation, input, timeout = 60000) {
      const path = routes[operation];
      if (!path) throw new HttpError(409, 'runtime_capability_unavailable');
      const read = operation === 'telegram.status';
      let response: Response;
      try {
        response = await transport(new URL(path, options.url), read
          ? {method: 'GET', signal: AbortSignal.timeout(timeout)}
          : {method: 'POST', headers: {authorization: `Bearer ${options.token}`, 'content-type': 'application/json'},
            body: JSON.stringify(input), signal: AbortSignal.timeout(timeout)});
      } catch {throw new HttpError(503, 'whatsapp_unavailable');}
      if (!response.ok) {
        const error = await response.json().catch(() => null) as {error?: string} | null;
        // A file too large for the door to fetch settles instead of retrying, as in Telegram.
        const code = response.status === 429 ? 'quota_paused' : operation === 'source.file' && error?.error === 'attachment_too_large' ? error.error :
          response.status === 400 ? 'whatsapp_rejected_request' : 'whatsapp_unavailable';
        throw new HttpError(response.status, code);
      }
      return object(await response.json());
    },
  };
}
