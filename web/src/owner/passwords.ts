// What the server refuses about passwords and codes, in words that say what to do next.
import { ApiError } from '../api.ts';

/** "Try again in 900 seconds" as something a person can wait for. */
function waitFor(message: string): string {
  const seconds = Number(/(\d+) seconds?/.exec(message)?.[1] ?? 0);
  if (!seconds) return 'Too many tries. Wait a few minutes, then try again.';
  const minutes = Math.ceil(seconds / 60);
  return `Too many tries. Wait ${minutes === 1 ? 'a minute' : `${minutes} minutes`}, then try again.`;
}

/**
 * `code` uses the one the owner of the restaurant made for somebody; `email` one that came by email, for whatever
 * it was asked. `prove` is a change that asks who is there first, with either the password or an emailed code.
 */
export type PasswordStep = 'change' | 'code' | 'invitation' | 'recovery' | 'make' | 'email' | 'prove';

/** `null` for anything the server already says plainly. */
export function passwordWords(step: PasswordStep, code: string, message: string): string | null {
  switch (code) {
    case 'RATE_LIMITED':
      return waitFor(message);
    case 'WRONG_PASSWORD':
      return 'That isn’t your current password. Check it and try again.';
    case 'SAME_PASSWORD':
      return 'The new password is the same as the current one. Choose a different one.';
    case 'NOT_FOUND':
      return step === 'code' || step === 'invitation' || step === 'recovery' ? 'That code isn’t right. Check every letter and number, and try again.' : null;
    case 'INVALID_RECOVERY_CODE':
      return 'That email and recovery code don’t match. Check both. Only your newest code works, and only once. If you have just chosen a new password, sign in with it.';
    case 'CODE_USED':
      return 'This code was already used. Ask the owner for a new one.';
    case 'CODE_EXPIRED':
      return step === 'code' || step === 'invitation' ? 'This code no longer works. Codes last one hour. Ask the owner for a new one.' : 'That code no longer works. Ask for a new one.';
    case 'INVALID_CODE':
      return 'That code isn’t right. Use the one in the newest message.';
    case 'NO_PASSWORD':
      return step === 'invitation' ? 'You have a Relay account with this email, without a password. Sign in with an emailed code, create a password under Setup, then come back with this invitation.' : null;
    case 'INVALID_CREDENTIALS':
      return step === 'invitation' ? 'You already have a Relay account with this email, so enter the password you use for it. If you forgot it, choose “Yes, but I forgot my password” above.' : null;
    case 'ACCOUNT_NOT_YOURS':
      return 'This account is also used at another restaurant, so a code from here can’t change its password.';
    default:
      return null;
  }
}

/** Runs one of the password steps; what it refuses is said in these words. */
export async function plainly<T>(step: PasswordStep, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    // The answer that got lost held the new code, and the one before it may have ended.
    const lost = step === 'make' && error instanceof ApiError && error.kind === 'unreachable';
    const words = lost ? 'Relay didn’t answer, so the code you had may no longer work. Make a new one once you’re connected.' : error instanceof ApiError ? passwordWords(step, error.code, error.message) : null;
    throw words && error instanceof ApiError ? new ApiError(error.kind, words, error.status, error.code, error.reasons, error.retryAfterSeconds) : error;
  }
}
