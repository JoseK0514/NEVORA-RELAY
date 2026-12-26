# Accounts and signing in

How a person proves who they are, what keeps them signed in, and how an account ends. The server
decides all of it; the iOS app and the browser only show it. Kitchen and pass screens are separate:
a device is paired with a location and each person unlocks it with their own PIN
(`/auth/devices/enroll`, `/auth/device/unlock`). Nothing below changes that.

Every way of signing in leads to the same account: the same id, restaurants and roles.

## Email

Relay sends mail through one small port, `Mailer` (`backend/src/app/mail.ts`). This build has one
implementation, a **test mailbox** in the memory of the API process. Nothing leaves the machine. It
is read at `http://127.0.0.1:<API port + 3>/` (4313 for the development stack; `RELAY_MAIL_PORT`
changes it), which listens on loopback only and exists only in development and test. Codes are never
written to the log or, in readable form, to the database.

`GET /meta` says whether mail can be sent: `email: { available: true }`. Where it is false, clients leave
out everything that needs it; the password, the owner's recovery code and the team's password code
keep working.

An address that was only typed proves nothing. It is **confirmed** once a code sent to it has come
back. Only a confirmed address can be used to sign in with a code or to choose a new password by
email. Nobody has to confirm to keep using their password.

### Challenges

Every code belongs to a challenge. Asking for a code answers

```json
{ "challengeId": "uuid", "expiresInSeconds": 600, "resendAfterSeconds": 30 }
```

and using it sends `challengeId` with `code` (six digits; spaces and dashes are ignored).

- A code works once, for ten minutes, and allows five wrong tries. Asking again makes a new challenge;
  the earlier one keeps working until it is used, expires or runs out of tries.
- The answer is the same whether or not the address has an account, is confirmed, or got a message.
- Asking too often answers `429 RATE_LIMITED` with `retryAfterSeconds`, for known and unknown addresses alike: for one
  address and purpose 30 seconds after each of the first three, then 2 minutes, doubling to an hour, forgotten after a
  day without asking. Also in an hour: people who are not signed in share 60 requests for one
  address on the network; one signed-in person has 20; and signed-in people share 60 for one address on the network
  where the message goes to an address nobody has confirmed yet.
- `422 INVALID_CODE`: wrong. `409 CODE_EXPIRED`: expired, used, or out of tries; ask for a new one.
- The message is in Spanish when `Accept-Language` starts with `es`, otherwise in English.

## Endpoints (all under `/api/v1`)

`remember` and `deviceLabel` are optional wherever a sign-in is made. See "Staying signed in".

| Request | Body | Answer |
| --- | --- | --- |
| `POST /auth/signin` | `email, password, remember?, deviceLabel?` | `token, expiresAt` |
| `POST /auth/signup` | `displayName, email, password, remember?, deviceLabel?` | `token, expiresAt, recoveryCode` |
| `POST /auth/signup/code` | `displayName, email` | challenge |
| `POST /auth/signup/code/use` | `challengeId, code, remember?, deviceLabel?` | `token, expiresAt, recoveryCode` |
| `POST /auth/email-code` | `email` | challenge |
| `POST /auth/email-code/use` | `challengeId, code, remember?, deviceLabel?` | `token, expiresAt` |
| `POST /auth/password/email` | `email` | challenge |
| `POST /auth/password/email/use` | `challengeId, code, password, remember?, deviceLabel?` | `token, expiresAt, recoveryCode` (null for whoever may not have one) |
| `POST /auth/email/confirm` (signed in) | `{}` | challenge, sent to the account's address |
| `POST /auth/email/change` (signed in) | `email, proof` | challenge, sent to the new address |
| `POST /auth/email/confirm/use` (signed in) | `challengeId, code` | `email, emailConfirmed: true` |
| `POST /auth/proof-code` (signed in) | `{}` | challenge, sent to the account's confirmed address; `409 EMAIL_NOT_CONFIRMED` otherwise |
| `POST /auth/password/create` (signed in, no password yet) | `newPassword, proof` | `changed: true, recoveryCode` |
| `POST /auth/password` (signed in) | `currentPassword, newPassword` | `changed: true, recoveryCode` |
| `POST /auth/recovery-code` (signed in) | `password`, or `proof` | `recoveryCode, createdAt` |
| `GET /auth/sessions` (signed in) | | `sessions: [...]` |
| `POST /auth/sessions/end` (signed in) | `sessionId` | `ended: 1` |
| `POST /auth/sessions/end-others` (signed in) | `{}` | `ended: n` |
| `GET /auth/account/deletion` (signed in) | | what deleting would do, see below |
| `POST /auth/account/delete` (signed in) | `proof, restaurants` | `deleted: true` |

`proof` is how a signed-in person shows that it is still them: `{ "password": "…" }`, or
`{ "challengeId": "…", "code": "…" }` from `/auth/proof-code`. A wrong password is
`422 WRONG_PASSWORD`, a wrong code `422 INVALID_CODE`.

All of these need the person's own sign-in. A PIN session on a shared device gets `403 PERMISSION_DENIED`.

`GET /session` adds to `user`: `emailConfirmed` and `hasPassword` (both null on a shared device), and at
the top level `trustedUntil` (null unless this device is remembered).

## Accounts without a password

`/auth/signup/code` makes an account from a confirmed address, without a password; it signs in with email
codes. `/auth/password/create` gives it one, on the same account: no new account and no new restaurant.
When the address already has an account, the message says so and holds no code.

`409 NO_PASSWORD` answers whoever changes, or proves themselves with, a password that is not there yet;
`409 HAS_PASSWORD` whoever creates one where there is one.

## New passwords

A new password, however it is made, ends every other sign-in of that person, every remembered device, the
team's open password codes, and the owner's recovery code. An owner is given the next recovery code with the
answer, once. Unlocked kitchen screens are left alone.

`POST /auth/password/reset` is the team's own way (the owner makes a code for a manager) and stays separate.

## Staying signed in

A sign-in lasts 12 hours. With `remember: true`, which clients send only when the person chose it on a
personal device, it lasts 30 days and does not extend itself. That is all "a trusted device" is: one
sign-in, kept longer, that its owner can see and end. It has nothing to do with pairing a kitchen device.
Signing out ends it.

`GET /auth/sessions`:

```json
{ "sessions": [ { "id": "uuid", "deviceLabel": "iPhone", "current": true, "signedInAt": "…", "lastActiveAt": "…", "expiresAt": "…", "trusted": true } ] }
```

Newest activity first, the current one at the top. `deviceLabel` is null when the client gave none. Kitchen
devices are not listed, and ending other sign-ins does not touch them.

## Deleting an account

`GET /auth/account/deletion`:

```json
{
  "restaurants": [
    { "businessId": "uuid", "name": "…", "role": "owner", "openTickets": 3, "pairedDevices": 2, "locations": 1,
      "canHandTo": [ { "membershipId": "uuid", "displayName": "…" } ] },
    { "businessId": "uuid", "name": "…", "role": "manager", "openTickets": 0, "pairedDevices": 0, "locations": 1, "canHandTo": [] }
  ],
  "hasPassword": true, "emailConfirmed": false
}
```

Restaurants where the person only works are left; nothing there stops. For each restaurant they own the
request says what happens to it: `restaurants: [{ "businessId": "uuid", "action": "close" }]` or
`{ "businessId": "uuid", "action": "hand_over", "membershipId": "uuid" }`. One missing or changed since is
`409 RESTAURANTS_CHANGED`: read again and ask again. Their own demo restaurant is not listed and ends with the account.

- **Handing over** makes an active manager the owner, at every location. The restaurant goes on. Their PIN stops
  working and shared screens they had open lock, because another manager may have set that PIN; they choose a new one.
- **Closing** ends it: its kitchen screens stop and are unpaired, its team loses access, open invitations and pairing
  codes stop working, its POS connection stops and the stored key to the POS is deleted.
- Invitations, pairing codes and password codes that the person made stop working, so that nobody comes back in through
  one. The same happens when a manager is removed from the team or is
  allowed less than before. An invitation or code also works only while its maker may still make one, whatever ended that. A restaurant they only worked at keeps a line in its
  audit log saying that they left.
- **Removed:** name, email, password, PINs, recovery code, every sign-in, and pending codes. The address is free for a new account.
- **Kept:** the restaurant's own records. Past tickets, stock history and the audit log show "Deleted account" in
  place of the name. In the audit log nothing else changes: what was done, when, on which device, and the id that ties
  one person's changes together. The server's own role still cannot change it; only the end of an account does
  (`auth_end_person`). A name that somebody typed into a reason stays. How long a closed
  restaurant's records are kept is a decision for the owner of NEVORA before launch; nothing erases them today.

A client that never got the answer can ask again: the ended session then answers `401 ACCOUNT_DELETED`, which means that it is done.

## Known limits

- **Nothing is mailed yet.** A real service is one more `Mailer`, a sending domain and a hosted server. All three
  need an approval and an account from NEVORA. Until then `GET /meta` must say `available: false` on any server
  that is not a development one, which `buildApi` does when it is given no `Mailer`.
- **An address can be taken before it is confirmed.** Whoever signs up with a password and somebody else's address
  blocks it for a new account. They get nothing with it: no code reaches them, and an unconfirmed address neither
  signs in by code nor resets a password. The person who owns the address needs help to free it.
- **Asking is limited per address, so somebody can use up another person's turns.** The wait is 30 seconds for the
  first three and grows to an hour. The password and the recovery code keep working meanwhile.
- **Guessing.** Five tries per code, and at most about sixty codes a day for one address over signing in and
  choosing a new password, leave a chance of about one in three thousand for each day of constant guessing at one
  account. Its owner gets a message for every one of those codes. A real service should add an alarm for that.
- **One address on the network.** A hosted server behind a proxy has to be told to trust that proxy, or everybody
  shares the 60 requests an hour. Part of the hosting work.
- The message to an address that has no code in it (`not_confirmed`, `signup_exists`) is the only place that says
  whether there is an account, and only the owner of the mailbox reads it.
