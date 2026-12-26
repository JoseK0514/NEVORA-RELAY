// The six digits that come by email: one field, asking for another, and the proof that it is still the
// same person at this screen. Used before signing in and in My account alike.
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { t } from '../i18n.ts';
import { ApiError } from '../api.ts';
import { ActionButton, Banner } from '../ui/parts.tsx';
import { tx } from '../ui/words.tsx';
import { SlowNote } from '../ui/wait.tsx';
import { Field, useOwner } from './kit.tsx';
import type { Proof } from './model.ts';
import type { Asked } from './session.ts';

const DIGITS = 6;
const digitsOf = (text: string): string => text.replace(/\D/g, '').slice(0, DIGITS);
export const complete = (code: string): boolean => code.length === DIGITS;

/** Whether the rest of what was typed can still be used after this refusal. */
const spent = (error: unknown): boolean => error instanceof ApiError && error.code === 'CODE_EXPIRED';
const words = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * One field for all six digits, so that pasting, the phone's suggestion from the message and a screen
 * reader all work as in any other field.
 */
export function CodeField({ value, onChange, error, busy = false, hint, focus = false, testId = 'code' }: {
  value: string;
  onChange: (code: string) => void;
  error: string | null;
  busy?: boolean;
  hint?: string;
  /** The code is all this step is about. */
  focus?: boolean;
  testId?: string;
}) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focus) field.current?.focus({ preventScroll: true });
  }, [focus]);
  // After a wrong one, the next digit typed takes its place.
  useEffect(() => {
    if (error && document.activeElement === field.current) field.current?.select();
  }, [error]);
  return (
    <div className="o-field">
      <label htmlFor={id}>{t('Code')}</label>
      <span className="o-digits">
        <input
          ref={field}
          id={id}
          inputMode="numeric"
          autoComplete="one-time-code"
          autoCorrect="off"
          spellCheck={false}
          pattern="[0-9]*"
          aria-describedby={error ? `${id}-error` : `${id}-hint`}
          aria-invalid={error ? true : undefined}
          aria-busy={busy || undefined}
          readOnly={busy}
          value={value}
          onChange={(event) => onChange(digitsOf(event.target.value))}
          data-secret=""
          data-testid={testId}
        />
        {busy ? <span className="spinner" aria-hidden="true" /> : null}
      </span>
      {error ? null : (
        <p id={`${id}-hint`} className="o-note">
          {hint ?? t('Six digits. It works for 10 minutes.')}
        </p>
      )}
      {/* Always there, so that what goes into it is read aloud. */}
      <div role="alert" className="o-code-error">
        {error ? (
          <p id={`${id}-error`} className="o-note tone-critical" data-testid={`${testId}-error`}>
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}

const clockOf = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/** Asks for another code, once the server would send one. */
export function Resend({ asked, again, disabled = false }: { asked: Asked; again: () => Promise<unknown>; disabled?: boolean }) {
  const [from, setFrom] = useState(asked.at + asked.resendAfterSeconds * 1000);
  const [now, setNow] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: string; good: boolean } | null>(null);
  const seen = useRef(asked.challengeId);
  if (seen.current !== asked.challengeId) {
    seen.current = asked.challengeId;
    setFrom(asked.at + asked.resendAfterSeconds * 1000);
    setNow(Date.now());
  }
  const left = Math.max(0, Math.ceil((from - now) / 1000));
  useEffect(() => {
    if (left === 0) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [left === 0]);
  const go = async () => {
    setBusy(true);
    setSaid(null);
    try {
      await again();
      setSaid({ text: t('A new code is on its way. Use the newest one.'), good: true });
    } catch (error) {
      const wait = error instanceof ApiError ? error.retryAfterSeconds : null;
      if (wait) {
        setFrom(Date.now() + wait * 1000);
        setNow(Date.now());
      }
      setSaid({ text: words(error), good: false });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="o-resend">
      <button type="button" className="link" disabled={disabled || busy || left > 0} onClick={() => void go()} data-testid="code-again">
        {left > 0 ? tx('Send a new code in %@', <span className="o-left">{clockOf(left)}</span>) : t('Send a new code')}
      </button>
      <p role="status" className={said && !said.good ? 'o-note tone-critical' : 'o-note'} data-testid="code-again-note">
        {said?.text}
      </p>
    </div>
  );
}

/** Where a code was sent, and the field for it. The sixth digit sends it: there is nothing else to press. */
export function CodeStep({ asked, sent, again, use, other }: {
  asked: Asked;
  /** Where it went, or would have gone. */
  sent: ReactNode;
  again: () => Promise<unknown>;
  use: (code: string) => Promise<unknown>;
  /** The way out for a mistyped address. */
  other?: { label: string; go: () => void };
}) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<{ text: string; retry: boolean } | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const send = async (digits: string) => {
    if (busy || !complete(digits)) return;
    setBusy(true);
    setRefusal(null);
    try {
      await use(digits);
    } catch (error) {
      if (!alive.current) return;
      if (spent(error)) setCode('');
      setRefusal({ text: words(error), retry: !(error instanceof ApiError) || error.kind !== 'server' || error.status >= 500 || error.status === 429 });
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  return (
    <form
      className="o-form"
      onSubmit={(event) => {
        event.preventDefault();
        void send(code);
      }}
      noValidate
      data-testid="code-step"
    >
      <p className="quiet">{sent}</p>
      <CodeField
        value={code}
        busy={busy}
        error={refusal?.text ?? null}
        hint={t('Six digits. They are checked as soon as you enter the last one.')}
        focus
        onChange={(next) => {
          setCode(next);
          setRefusal(null);
          if (next !== code) void send(next);
        }}
      />
      {refusal?.retry ? <ActionButton title={t('Try again')} icon="again" kind="plain" onClick={() => void send(code)} testId="code-retry" /> : null}
      <SlowNote on={busy} />
      <div className="o-code-ways">
        <Resend asked={asked} again={again} disabled={busy} />
        {other ? (
          <button type="button" className="link" disabled={busy} onClick={other.go} data-testid="code-other">
            {other.label}
          </button>
        ) : null}
      </div>
    </form>
  );
}

export function Secret({ label, complete: fill, hint, error = null, value, onChange, testId }: { label: string; complete: 'current-password' | 'new-password'; hint?: string; error?: string | null; value: string; onChange: (text: string) => void; testId: string }) {
  return (
    <Field label={label} hint={hint} error={error}>
      {(id, describedBy) => <input id={id} type="password" autoComplete={fill} maxLength={200} aria-describedby={describedBy} aria-invalid={error ? true : undefined} value={value} onChange={(e) => onChange(e.target.value)} data-testid={testId} />}
    </Field>
  );
}

/** What someone gives to show that it is still them, before something that an open screen must not be enough for. */
export function useProof() {
  const owner = useOwner();
  const { user } = owner.state.session ?? {};
  const mail = owner.state.meta?.email?.available === true && user?.emailConfirmed === true;
  const [byCode, setByCode] = useState(false);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [asked, setAsked] = useState<Asked | null>(null);
  const withPassword = user?.hasPassword !== false;
  const coded = !withPassword || byCode;
  const proof: Proof | null = coded ? (asked && complete(code) ? { challengeId: asked.challengeId, code } : null) : password ? { password } : null;
  return {
    proof,
    /** Nothing that was typed is left behind once it was used. */
    clear: () => {
      setPassword('');
      setCode('');
      setAsked(null);
    },
    fields: { mail, email: user?.email ?? '', withPassword, coded, password, code, asked, setByCode, setPassword, setCode, setAsked, ask: owner.askProof },
  };
}

/** The password, or a code sent to the confirmed address. The button of the form around it sends it. */
export function ProofFields({ of, label, testId }: { of: ReturnType<typeof useProof>['fields']; label?: string; testId: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ask = async () => {
    const asked = await of.ask();
    of.setCode('');
    of.setAsked(asked);
  };
  const first = async () => {
    setBusy(true);
    setError(null);
    try {
      await ask();
    } catch (e) {
      setError(words(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="o-proof">
      {!of.coded ? (
        <Secret label={label ?? t('Your password')} complete="current-password" value={of.password} onChange={of.setPassword} testId={testId} />
      ) : !of.mail ? (
        <Banner tone="warning" text={t('This needs a code sent to your email, and Relay can’t send email right now.')} testId="proof-no-mail" />
      ) : of.asked ? (
        <div>
          <CodeField value={of.code} onChange={of.setCode} error={null} hint={t('We sent it to %@. It works for 10 minutes.', of.email)} focus testId={`${testId}-code`} />
          <Resend asked={of.asked} again={ask} />
        </div>
      ) : (
        <div className="o-proof-ask">
          <p className="quiet">{t('To show that it’s you, enter a code we send to %@.', of.email)}</p>
          <ActionButton title={t('Email me a code')} icon="envelope" kind="plain" pending={busy} onClick={() => void first()} testId={`${testId}-ask`} />
          <p role="alert" className="o-note tone-critical">
            {error}
          </p>
        </div>
      )}
      {/* The same button either way, so the keyboard stays on it. */}
      {of.withPassword && of.mail ? (
        <button type="button" className="link" onClick={() => of.setByCode(!of.coded)} data-testid={`${testId}-other`}>
          {of.coded ? t('Use my password instead') : t('Use an emailed code instead')}
        </button>
      ) : null}
    </div>
  );
}
