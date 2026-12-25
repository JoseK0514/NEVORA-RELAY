// The sound of a new ticket: two soft tones, made here, so there is no file to load. A browser lets a
// page make a sound only once somebody has touched it, so it is made ready at the first tap or key.
// Nothing here ever fails aloud: a browser without sound shows the ticket all the same.
const KEY = 'relay.sound';

let context: AudioContext | null = null;
/** The choice made since the page opened, for a browser that keeps nothing. */
let chosen: boolean | null = null;

/** Somebody has touched the page, which is what a browser waits for. */
let touched = false;
/** That first touch is still going on, and it woke the sound. */
let waking = false;
const listeners = new Set<() => void>();
const say = () => {
  for (const listener of listeners) listener();
};

/** Makes the sound ready, as far as the browser lets it. */
export async function makeReady(): Promise<void> {
  try {
    if (!context) {
      context = new AudioContext();
      context.addEventListener('statechange', say);
      say();
    }
    if (touched && context.state !== 'running') await context.resume();
  } catch {
    // No sound in this browser.
  }
}

/** For the screen: whether the sound still waits for the first touch. Never so where there is no sound. */
export const soundSleeps = (): boolean => !touched && context !== null && context.state !== 'running';
export const soundStore = {
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

/** Whether the tap that is going on is the one that woke the sound. Answers yes once. */
export function wasWaking(): boolean {
  const was = waking;
  waking = false;
  return was;
}

/** From the first touch on. A tablet may put the sound to sleep, so every later touch wakes it. */
export function listenForTouch(): void {
  const quietly = { capture: true, passive: true } as const;
  const touch = () => {
    if (!touched) {
      waking = soundSleeps();
      touched = true;
      say();
    }
    void makeReady();
  };
  for (const begin of ['pointerdown', 'keydown'] as const) window.addEventListener(begin, () => void (waking = false), quietly);
  for (const kind of ['pointerup', 'click', 'keydown'] as const) window.addEventListener(kind, touch, quietly);
}

/** The switch belongs to the device, not to the person: it stays as it is for whoever works next. */
export function soundIsOn(): boolean {
  if (chosen !== null) return chosen;
  try {
    return localStorage.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setSound(on: boolean): void {
  chosen = on;
  try {
    if (on) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, 'off');
  } catch {
    // Storage is blocked: the choice lasts for this visit only.
  }
}

/** One tone that swells for a moment and dies away. */
function tone(on: AudioContext, frequency: number, at: number, loudness: number): void {
  const voice = on.createOscillator();
  const volume = on.createGain();
  voice.type = 'sine';
  voice.frequency.value = frequency;
  volume.gain.setValueAtTime(0.0001, at);
  volume.gain.exponentialRampToValueAtTime(loudness, at + 0.02);
  volume.gain.exponentialRampToValueAtTime(0.0001, at + 0.7);
  voice.connect(volume).connect(on.destination);
  voice.start(at);
  voice.stop(at + 0.75);
}

export function chime(): void {
  // Asleep means that nobody has touched this page yet. A sound kept for later would come at a wrong moment.
  if (context?.state !== 'running') return;
  try {
    tone(context, 659.25, context.currentTime, 0.16);
    tone(context, 987.77, context.currentTime + 0.13, 0.12);
  } catch {
    // No sound in this browser.
  }
}
