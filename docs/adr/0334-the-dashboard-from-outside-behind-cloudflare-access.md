# ADR-0334: The dashboard from outside, behind Cloudflare Access

<status>
Accepted on 2026-11-30. The owner wants the company install on its own machine at home and its dashboard at an address
on their own domain, at home and outside, through Cloudflare, and said "build it". Amends
[ADR-0162](0162-telegram-mini-app.md) ("It must never be public"): the dashboard stays off the internet unless the
owner sets an outside address, and then only a Cloudflare Access login reaches it. Keeps
[ADR-0190](0190-one-owner-login.md) (one owner password) and [ADR-0265](0265-member-mini-app.md) (the tunnel).
</status>

## Context

- The dashboard answered only `127.0.0.1:PORT` and `localhost:PORT`; every other Host or Origin got 403. Its container
  can control Docker, so it was never meant to be public.
- Five wrong passwords from anyone pause the owner's sign-in, and the first visitor creates the password. A dashboard
  that strangers can reach is a lockout and a takeover risk, even with a password.
- The mini app already runs a Cloudflare tunnel, with no open port.

## Decision

```
  browser ──► Cloudflare Access ──► tunnel ──► nocheh-dashboard
              (email code,          (second      checks: Host = outside address,
               owner only)           hostname)   Access token signed for this app
```

1. Three settings in Settings › Telegram › Mini app, all three or none: `NOCHEH_DASHBOARD_OUTSIDE_URL` (an https
   address with no port or path, apart from the mini app's), `NOCHEH_ACCESS_TEAM` (the Zero Trust team name) and
   `NOCHEH_ACCESS_AUD` (the Access application's audience tag). They need the mini app's tunnel. The dashboard reads
   them from .env at most every 30 seconds, as it reads the mini app's launch check (ADR-0251), so they need no Apply.
2. The tunnel and the dashboard share one more network, `dashboard-outside`, with no way out. The owner adds a second
   public hostname to the tunnel with the service `http://nocheh-dashboard:PORT`.
3. A request whose Host is the outside address must carry `Cf-Access-Jwt-Assertion`. The dashboard checks its RS256
   signature with the team's keys (`https://TEAM.cloudflareaccess.com/cdn-cgi/access/certs`, fetched again for an
   unknown key at most once a minute), the issuer, the audience, `exp` and `nbf`. Otherwise 403 `access_required`.
4. A request that came through Cloudflare (`Cf-Ray`, `Cf-Connecting-Ip` or an Access token) is never local, whatever
   Host it names, so a tunnel that rewrites Host cannot skip the check. Any other Host stays 403 `invalid_host`.
5. From outside only a signed-in browser: no installation token, no phone session, no `/mini-app/*` route, and no first
   password (403 `password_create_at_home`). The outside Origin is the only Origin it accepts. Its session cookie adds
   `Secure`.

## Consequences

- With the settings empty nothing changes: the dashboard answers only its local address.
- Strangers never reach the Nocheh password, so they cannot pause the owner's sign-in.
- The owner sets up Cloudflare Access by hand: a self-hosted application for the address, allowing only their email.
  Zero Trust is free for this but asks for a payment card at sign-up.
- Cloudflare limits a request body to 100 MB on the free plan, so a larger import upload works only at home.
- A connector whose sign-in returns to the dashboard (Gmail, Notion, GitHub) returns to the address it was set up with.
