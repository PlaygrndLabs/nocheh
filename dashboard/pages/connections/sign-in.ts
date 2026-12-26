/**
 * A sign-in on Notion's or Google's own page. Their return address is the same for every sign-in, so the dashboard
 * remembers in this tab which service it was for, yours or a project's, until the browser comes back.
 */
import {href} from '../../lib/routes';

export type ServiceId = 'notion' | 'gmail' | 'sheets' | 'github' | 'gitlab';
/** A service of a project, or your own without one. */
export type ServiceTarget = {service: ServiceId; project?: string};

const key = 'nocheh.sign-in.v1';

export function leaveToSignIn(target: ServiceTarget, url: string) {
  try {
    sessionStorage.setItem(key, JSON.stringify(target));
  } catch {
    /* without storage the sign-in comes back as your own; a project's Notion then says it expired */
  }
  window.location.assign(url);
}

/** What the sign-in that just came back was for, once; null when this tab started none. */
export function returnedFor(): ServiceTarget | null {
  try {
    const saved = sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    return saved ? (JSON.parse(saved) as ServiceTarget) : null;
  } catch {
    return null;
  }
}

/** The address that opens a service's panel: on the project's own page, or on the Connections page. */
export const serviceHref = (target: ServiceTarget, onProject = false) =>
  onProject
    ? href('projects', {project: target.project, tab: 'connections', service: target.service})
    : href('connections', target);

// Why the last sign-in failed, for the service's panel, which may be on another page than the one that finished it.
let failure: (ServiceTarget & {text: string}) | null = null;
export const signInFailed = (target: ServiceTarget, text: string) => void (failure = {...target, text});
export const signInFailure = (target: ServiceTarget) =>
  failure?.service === target.service && failure.project === target.project ? failure.text : null;
export const forgetSignInFailure = () => void (failure = null);
