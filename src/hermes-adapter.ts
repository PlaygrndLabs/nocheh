import { HttpError, object } from './http.js';
import { NO_CREDIT } from './security/out-of-credit.js';
import { runtimeOperations, type RuntimeAdapter, type RuntimeOperation } from './runtime.js';

type Options = {url: string; token: string; fetch?: typeof fetch};
/** Only this adapter knows the private paths of the helper services the Hermes service hosts. The agent itself is in
 * `agent/hermes.ts` (ADR-0234); Telegram is Nocheh's own bot, in `frontdoor/telegram.ts` (ADR-0235). */
export function hermesAdapter(options: Options): RuntimeAdapter {
  const transport = options.fetch ?? fetch;
  const routes: Partial<Record<RuntimeOperation, string>> = {
    'guard.detect': '/internal/detect',
    'memory.filter':'/internal/memory/filter',
    'usage.price':'/internal/usage/price',
    'file.extract':'/internal/extract',
    'file.summarize':'/internal/file/summarize',
    'voice.transcribe':'/internal/transcribe',
    'image.read':'/internal/image',
    'tasks.read':'/internal/tasks/read',
  };
  return {
    id: 'hermes',
    capabilities: Object.freeze(Object.fromEntries(runtimeOperations.map(op => [op, !!routes[op]]))) as Record<RuntimeOperation, boolean>,
    async call(operation, input, timeout = 120000) {
      const path = routes[operation];
      if (!path) throw new HttpError(409, 'runtime_capability_unavailable');
      const {channel: _channel, ...payload} = input;
      const response = await transport(new URL(path, options.url), {
        method: 'POST',
        headers: {authorization: `Bearer ${options.token}`, 'content-type': 'application/json'},
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeout),
      });
      if (!response.ok) {
        let code = response.status === 429 ? 'quota_paused' : 'runtime_unavailable';
        const error = await response.json().catch(() => null) as {error?: string} | null;
        // No provider chosen in Settings › Models is a waiting condition, not a runtime fault.
        // Nor is a provider account out of credit (ADR-0485).
        if (error?.error === 'provider_not_configured' || error?.error === NO_CREDIT) code = error.error;
        // The local finder, once it is the secret check (ADR-0517), says so when it cannot answer.
        else if (operation === 'guard.detect' && (error?.error === 'detector_contract_rejected' || error?.error === 'finder_unavailable')) code = error.error;
        throw new HttpError(response.status, code);
      }
      return object(await response.json());
    },
  };
}
