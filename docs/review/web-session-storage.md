# What the browser client keeps, for whoever hosts it

This describes the web client as it is on this branch. It is meant for a development machine and made-up
data. Nothing here has been hosted, and none of the hosting work below has been done.

## What is stored, and where

| Key | Where | What it is | How long |
| --- | --- | --- | --- |
| `relay.device` | `localStorage` | Bearer token of a paired kitchen or pass screen | Until the device is unpaired by it or by a manager. It has no end date of its own. |
| `relay.session` | `sessionStorage` | Bearer token of the person who typed a PIN on that screen | Until Lock, or the tab closes. The server ends it, and asks for a PIN again after 15 minutes without an action. |
| `relay.owner` | `sessionStorage`, or `localStorage` when "Keep me signed in on this browser for 30 days" is ticked | Bearer token of an owner or manager | 12 hours at the server, and no longer than the tab. Ticked: 30 days (`RELAY_TRUSTED_DEVICE_DAYS`), across tabs and restarts. Never in both places. |
| `relay.owner.place` | `sessionStorage` | Which restaurant and location is open. Not a secret. | The tab |
| `relay.owner.code` | `sessionStorage` | While a code by email is awaited: the email address, the challenge's ID and when it was asked. Never the code. | Until it is used, left or has expired (10 minutes) |
| `relay.sound` | `localStorage` | Whether new tickets make a sound. Not a secret. | Until changed |

Signing out, an ended sign-in and a deleted account remove `relay.owner` from both places, and `relay.owner.code`.
They leave `relay.device`, because the screen belongs to the restaurant. Passwords, PINs, emailed codes, recovery
codes, invitation codes and pairing codes are held in memory while they are on screen and are never stored by the
page. A browser's own password manager is outside this.

Requests carry the token in an `Authorization` header. The client sets and reads no cookies, so another site cannot
make a signed-in request on somebody's behalf by itself (no CSRF surface today).

## What a script injection could reach

Any script that runs on this origin can read everything in the table, and send it elsewhere. That means:

- **The owner's or manager's token.** Everything that person may do, from any computer, until the session ends: 12
  hours, or up to 30 days when it is remembered. "Where you're signed in" shows the same entry, because it is the same
  session, so the theft does not appear as a new one. Changing the password, "Sign out of other devices" from another
  device, or ending that entry stops it.
- **What the token alone does not do.** Changing the password or the email, making a recovery code and deleting the
  account each ask for the password or an emailed code again. A script on the page could still wait for them to be typed.
- **The device token.** It names a paired screen. A step in the kitchen also needs a person's PIN session, which the
  same script could read while somebody is working.
- **What is on screen**, including names, tickets and stock, and a one-time code while it is shown.

One origin serves the kitchen at `/` and the owner at `/owner`. A flaw in either reaches the storage of both. If
somebody uses `/owner` on the browser of a wall tablet, its owner token lies next to the device token there.

What is in place now: React writes text as text, there is no `innerHTML`, `eval` or `new Function` in `web/src`,
there are no third-party scripts, fonts or analytics, and tokens are kept as hashes at the server. That lowers the
chance of an injection. It does not limit what one could do.

## What hosting needs

1. **HTTPS only**, with a redirect and HSTS. Bearer tokens and passwords must never cross plain HTTP.
2. **Tokens out of the reach of scripts.** The server sets each session as a cookie that is `HttpOnly`, `Secure`,
   `SameSite=Strict` (or `Lax`), `Path=/`, with a `__Host-` name, and with `Max-Age` only when it is to be remembered. Or a small
   server in front keeps the tokens and gives the browser such a cookie. The device, the PIN session and the owner
   each need their own, because one browser can hold all three.
3. **CSRF protection from the moment cookies are used.** `SameSite` is not enough alone: check `Origin` (or
   `Sec-Fetch-Site`) on every request that changes something, and keep requiring `application/json`.
4. **A Content Security Policy**, as a header and tested first in report-only mode. A start that fits the present build:
   `default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`.
   This has not been tried. A few placeholders set their width with a style attribute, which is why `style-src-attr` is there.
5. **Other headers:** `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store` on
   `/api`, and a `Permissions-Policy` that allows the screen wake lock and nothing else that is not used.
6. **Consider two origins**, one for kitchen screens and one for owners, so that a flaw in one cannot read the other.
7. **The release build** (`npm run build`), without the testing tools and without source maps. The development mailbox
   must not exist on a hosted server.
8. **The proxy.** The limit of 60 requests an hour for people who are not signed in counts network addresses. The API has to be
   told which proxy to trust, or everybody shares one count (see "Known limits" in `docs/architecture/accounts.md`).
9. **No tokens in logs**: the proxy must not write `Authorization` or `Cookie` headers.

In the client, step 2 changes `src/owner/session.ts` (`OwnerTokens`) and `browserTokens` in `src/api.ts`, the only two
places that read or write a token. The live board and the owner's updates read their event stream with `fetch`, so they work with a cookie as well.
