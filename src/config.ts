import { readFileSync } from 'node:fs';
import { DETECTOR_VERSION } from './guard.js';
import { assistantPolicy } from './assistant-policy.js';
import {storageLayout} from './stores/config.js';
import {groupReplies} from './telegram-addressing.js';

export function secret(name: string): string {
  const path = process.env[`${name}_FILE`];
  const value = process.env[name]?.trim() ?? (path ? readFileSync(path, 'utf8').trim() : undefined);
  if (!value || value.length < 24) throw new Error(`Missing or short ${name}`);
  return value;
}

/** Settings: guard checks at once. Events prepared side by side for the secret guard. */
export function guardChecks():number {
  const value=process.env.NOCHEH_PARALLEL_GUARD_CHECKS?.trim()||'3';
  if(!/^[1-4]$/.test(value))throw new Error('Invalid NOCHEH_PARALLEL_GUARD_CHECKS');
  return Number(value);
}

export type Service = 'nocheh-app';
export function settings() {
  const layout=storageLayout();
  const service = process.env.NOCHEH_SERVICE ?? 'nocheh-app';
  if (service!=='nocheh-app') throw new Error('Invalid service');
  const mode = process.env.GUARD_MODE === 'auto' ? 'on' : process.env.GUARD_MODE ?? 'on';
  if (!['off', 'on'].includes(mode)) throw new Error('Invalid guard mode');
  guardChecks(); // An invalid Settings value stops startup instead of the first preparation.
  groupReplies(process.env); // So does a malformed group reply setting, instead of the first group message.
  // The agent login (ADR-0295): Hermes holds it instead of SERVICE_TOKEN, so the two must never be the same key.
  const token=secret('SERVICE_TOKEN'),agentKey=secret('AGENT_KEY');
  if(agentKey.length<32||agentKey===token)throw new Error('AGENT_KEY must contain at least 32 characters and differ from SERVICE_TOKEN');
  return {
    service: service as Service, host: process.env.HOST ?? '0.0.0.0', port: Number(process.env.PORT ?? 8780),
    token, agentKey, databasePassword: '',storageLayout:layout,
    dataDir: process.env.NOCHEH_DATA_DIR ?? '/data',
    hermesUrl: process.env.HERMES_URL ?? 'http://hermes:8781',
    telegramUrl: process.env.TELEGRAM_URL ?? 'http://nocheh-telegram:8784',
    whatsappUrl: process.env.WHATSAPP_URL ?? 'http://nocheh-whatsapp:8791',
    honchoUrl:process.env.HONCHO_URL??'http://honcho-api:8000',
    honchoEnabled:process.env.NOCHEH_HONCHO_ENABLED==='true',
    memoryToken:process.env.NOCHEH_MEMORY_TOKEN??'',
    // Honcho's meter (services/honcho/meter.py), where memory learning asks the memory model (ADR-0380).
    memoryMeterUrl:process.env.NOCHEH_MEMORY_METER_URL??'http://honcho-provider-gateway:8790',
    guardMode: mode as 'off' | 'on',
    detectorVersion:`${DETECTOR_VERSION}:${process.env.NOCHEH_GUARD_ROUTE_MODEL || process.env.NOCHEH_MODEL || 'claude-sonnet-5-5'}`,
    assistant:assistantPolicy(process.env.ASSISTANT_POLICY_FILE),
  };
}
export type Settings = ReturnType<typeof settings>;
