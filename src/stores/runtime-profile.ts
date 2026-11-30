import type {Reader} from '../access.js';
import {canonical,digest} from '../archive.js';
import type {GuardBinding} from './guards.js';

/** The chat whose Hermes profile a turn uses: its own, or for a topic its group's, as a group and its topics share one
 * profile and each keeps its own daily session (ADR-0330). Scopes.apply_revision takes the same chat from the pass. */
const profileChat=(principal:Reader)=>principal.scope??principal.space!;
export const defaultLogicalProfile=(principal:Reader)=>'nocheh-'+digest(profileChat(principal)).slice(0,24);
/** The default owner/group profile shares its native notes across transports;
 * named profiles remain distinct within the same conversation and generation. */
export const namedProfile=(principal:Reader)=>principal.logical_profile&&principal.logical_profile!==defaultLogicalProfile(principal)?principal.logical_profile:undefined;
/** The Hermes profile a turn runs in. Scopes.apply_revision (services/hermes/scopes.py) derives the same name from the same
 * claims. A private answer's record is part of it, so each answer is its own conversation and never sees another
 * answer's groups (ADR-0249). So is the owner's ask about a member (step 4b): each ask is a conversation of its own that
 * no later turn carries or opens. */
export function runtimeProfile(principal:Reader,binding:GuardBinding) {
  return 'nocheh-'+digest(canonical([binding.generation,profileChat(principal),principal.scope===null?'owner':'scoped',
    binding.epoch,principal.purpose==='filter'?'filter':'assistant',...(namedProfile(principal)?[namedProfile(principal)]:[]),
    ...(principal.answer!==undefined?['answer:'+principal.answer]:[]),...(principal.memberRead!==undefined?['member_read:'+principal.memberRead]:[])])).slice(0,24);
}
