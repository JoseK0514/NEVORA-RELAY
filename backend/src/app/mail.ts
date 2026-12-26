// Mail that Relay sends to a person. The rest of the server knows only `Mailer`. This build has one: a
// test mailbox in memory. A real service is a separately approved step; it would implement the same port.
import { createServer, type Server } from 'node:http';

export type Language = 'en' | 'es';

export type MailKind =
  'signin' | 'reset' | 'confirm' | 'change' | 'signup' | 'proof' | 'not_confirmed' | 'signup_exists' | 'email_changed' | 'password_changed' | 'now_owner' | 'account_deleted';

export interface Mail {
  to: string;
  kind: MailKind;
  language: Language;
  /** Only for the kinds that carry one. It is in the text of the message and nowhere else. */
  code?: string;
  minutes?: number;
  /** The restaurant that `now_owner` is about. */
  restaurant?: string;
}

export interface Mailer {
  send(mail: Mail): Promise<void>;
}

type Words = { subject: string; text: string };
const notYou = {
  en: 'If you didn’t ask for this, you can ignore this message. Nobody at Relay will ask you for this code.',
  es: 'Si no lo pediste, ignora este mensaje. Nadie de Relay te pedirá este código.',
};
const code = (en: string, es: string, subjectEn: string, subjectEs: string) => ({
  en: (m: Mail): Words => ({ subject: subjectEn, text: `Your Relay code is ${m.code}\n\n${en} It works once, for ${m.minutes} minutes.\n\n${notYou.en}` }),
  es: (m: Mail): Words => ({ subject: subjectEs, text: `Tu código de Relay es ${m.code}\n\n${es} Sirve una vez, durante ${m.minutes} minutos.\n\n${notYou.es}` }),
});
const plain = (subjectEn: string, en: string, subjectEs: string, es: string) => ({
  en: (m: Mail): Words => ({ subject: subjectEn, text: en.replace('{restaurant}', m.restaurant ?? '') }),
  es: (m: Mail): Words => ({ subject: subjectEs, text: es.replace('{restaurant}', m.restaurant ?? '') }),
});

const WORDS: Record<MailKind, Record<Language, (m: Mail) => Words>> = {
  signin: code('Enter it to sign in.', 'Escríbelo para entrar.', 'Your code to sign in to Relay', 'Tu código para entrar a Relay'),
  reset: code(
    'Enter it to choose a new password.',
    'Escríbelo para elegir una contraseña nueva.',
    'Your code for a new Relay password',
    'Tu código para una contraseña nueva de Relay',
  ),
  confirm: code('Enter it to confirm this address.', 'Escríbelo para confirmar esta dirección.', 'Confirm your email for Relay', 'Confirma tu correo para Relay'),
  change: code(
    'Enter it to use this address for Relay.',
    'Escríbelo para usar esta dirección en Relay.',
    'Confirm your new email for Relay',
    'Confirma tu correo nuevo para Relay',
  ),
  signup: code('Enter it to make your account.', 'Escríbelo para crear tu cuenta.', 'Your code to start with Relay', 'Tu código para empezar con Relay'),
  proof: code('Enter it to show that it is you.', 'Escríbelo para confirmar que eres tú.', 'Your Relay code', 'Tu código de Relay'),
  not_confirmed: plain(
    'Your email isn’t confirmed in Relay',
    'Somebody asked Relay for a code for this address. It isn’t confirmed yet, so no code can be sent.\n\nSign in with your password and confirm it under Setup, My account. If you forgot your password, an owner can use their recovery code, and everybody else can ask the owner for a password code.',
    'Tu correo no está confirmado en Relay',
    'Alguien pidió un código de Relay para esta dirección. Todavía no está confirmada, así que no se puede enviar un código.\n\nEntra con tu contraseña y confírmala en Ajustes, Mi cuenta. Si la olvidaste, un dueño puede usar su código de recuperación, y los demás pueden pedir al dueño un código para la contraseña.',
  ),
  signup_exists: plain(
    'You already have a Relay account',
    'Somebody asked to use this address for a Relay account. It already has one, so nothing changed.\n\nSign in with this address instead.',
    'Ya tienes una cuenta de Relay',
    'Alguien quiso usar esta dirección para una cuenta de Relay. Ya tiene una, así que nada cambió.\n\nEntra con esta dirección.',
  ),
  email_changed: plain(
    'Your Relay email changed',
    'Your Relay account now uses another email address. This one no longer signs in.\n\nIf this wasn’t you, change your password now or ask the owner of your restaurant for help.',
    'Tu correo de Relay cambió',
    'Tu cuenta de Relay ahora usa otro correo. Este ya no sirve para entrar.\n\nSi no fuiste tú, cambia tu contraseña ahora o pide ayuda al dueño de tu restaurante.',
  ),
  password_changed: plain(
    'Your Relay password changed',
    'The password of your Relay account was changed, and your other sign-ins ended.\n\nIf this wasn’t you, choose a new one with “Forgot password?” on the sign-in screen.',
    'Tu contraseña de Relay cambió',
    'Se cambió la contraseña de tu cuenta de Relay y se cerraron tus otras sesiones.\n\nSi no fuiste tú, elige una nueva con “¿Olvidaste tu contraseña?” en la pantalla para entrar.',
  ),
  now_owner: plain(
    'You now own a restaurant in Relay',
    'The owner of {restaurant} handed it over to you in Relay. You now see and manage everything there.\n\nOpen Setup, then My account, and make your recovery code. If you use a PIN on shared screens, choose a new one under My PIN: the old one stopped working.',
    'Ahora eres dueño de un restaurante en Relay',
    'El dueño de {restaurant} te lo entregó en Relay. Ahora ves y administras todo ahí.\n\nAbre Ajustes, luego Mi cuenta, y crea tu código de recuperación. Si usas un PIN en pantallas compartidas, elige uno nuevo en Mi PIN: el anterior ya no sirve.',
  ),
  account_deleted: plain(
    'Your Relay account was deleted',
    'Your Relay account was deleted, as asked. Nobody can sign in with it any more.',
    'Tu cuenta de Relay se eliminó',
    'Tu cuenta de Relay se eliminó, como se pidió. Ya nadie puede entrar con ella.',
  ),
};

export const wordsOf = (mail: Mail): Words => WORDS[mail.kind][mail.language](mail);

export interface Received extends Words {
  to: string;
  kind: MailKind;
  code: string | null;
  at: string;
}

const KEPT = 200;

/** Keeps the last messages in memory. Nothing leaves this process, and a restart empties it. */
export class TestMailbox implements Mailer {
  private readonly received: Received[] = [];

  async send(mail: Mail): Promise<void> {
    this.received.unshift({ to: mail.to, kind: mail.kind, ...wordsOf(mail), code: mail.code ?? null, at: new Date().toISOString() });
    this.received.length = Math.min(this.received.length, KEPT);
  }

  messages(to?: string): Received[] {
    return this.received.filter((m) => to === undefined || m.to === to.trim().toLowerCase());
  }
}

const html = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * Shows the test mailbox to whoever sits at this machine: a page at `/`, and JSON at `/messages`. It holds
 * codes that open accounts, so it listens on loopback only, whatever the API listens on, and answers only
 * requests addressed to this machine by its loopback name (a web page elsewhere cannot be pointed here).
 */
export function serveMailbox(mailbox: TestMailbox, port: number): Promise<Server> {
  const server = createServer((req, res) => {
    const host = (req.headers.host ?? '').replace(/:\d+$/, '');
    const end = (status: number, type: string, body: string) => {
      res.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" });
      res.end(body);
    };
    if ((host !== '127.0.0.1' && host !== 'localhost') || req.headers.origin) return end(403, 'text/plain', 'Only from this machine.');
    if (req.method !== 'GET') return end(405, 'text/plain', 'Only GET.');
    const url = URL.parse(req.url ?? '/', 'http://127.0.0.1');
    if (!url) return end(400, 'text/plain', 'Not an address.');
    const messages = mailbox.messages(url.searchParams.get('to') ?? undefined);
    if (url.pathname === '/messages') return end(200, 'application/json', JSON.stringify({ messages }));
    if (url.pathname !== '/') return end(404, 'text/plain', 'Not found.');
    const list = messages.map((m) => `<article><small>${html(m.to)} · ${html(m.at)}</small><h2>${html(m.subject)}</h2><pre>${html(m.text)}</pre></article>`).join('');
    end(
      200,
      'text/html',
      `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><meta http-equiv="refresh" content="5"><title>Relay test mailbox</title><style>body{font:16px/1.5 system-ui;max-width:640px;margin:40px auto;padding:0 20px;color-scheme:light dark}article{border-top:1px solid #8884;padding:16px 0}h1{font-size:24px}h2{font-size:17px;margin:4px 0}pre{font:inherit;white-space:pre-wrap;margin:0}</style><h1>Relay test mailbox</h1><p>Messages this development server would have sent. Nothing leaves this machine.</p>${list || '<p>No messages yet.</p>'}</html>`,
    );
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}
