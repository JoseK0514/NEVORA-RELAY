// Reads a text/event-stream body. The browser's own EventSource cannot send the sign-in header,
// so the stream is read from fetch and parsed here.

export interface ServerEvent {
  name: string;
  data: string;
}

export class ServerEventParser {
  private buffer = '';
  private name = '';
  private data: string[] = [];

  /** Feed the next piece of the stream; returns the events it completed. */
  feed(chunk: string): ServerEvent[] {
    this.buffer += chunk;
    const events: ServerEvent[] = [];
    for (;;) {
      const end = this.buffer.search(/\r\n|\n|\r/);
      if (end < 0) break;
      // A lone carriage return at the very end may be the first half of \r\n: wait for more.
      if (this.buffer[end] === '\r' && end === this.buffer.length - 1) break;
      const line = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + (this.buffer.startsWith('\r\n', end) ? 2 : 1));
      const event = this.line(line);
      if (event) events.push(event);
    }
    return events;
  }

  private line(line: string): ServerEvent | null {
    if (line === '') {
      if (this.name === '' && this.data.length === 0) return null;
      const event = { name: this.name || 'message', data: this.data.join('\n') };
      this.name = '';
      this.data = [];
      return event;
    }
    if (line.startsWith(':')) return null;
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') this.name = value;
    else if (field === 'data') this.data.push(value);
    return null;
  }
}

/** A position in a location's event stream: "<location>:<epoch>:<sequence>". */
export function parseCursor(text: string): { epoch: number; sequence: number } | null {
  const parts = text.split(':');
  if (parts.length !== 3) return null;
  const epoch = Number(parts[1]);
  const sequence = Number(parts[2]);
  if (!Number.isInteger(epoch) || !Number.isInteger(sequence)) return null;
  return { epoch, sequence };
}

export type Continuity = 'next' | 'duplicate' | 'gap';

/** Whether an event follows the last position this client was told about. */
export function continuity(known: string | null, incoming: string, previous: string | null | undefined): Continuity {
  const next = parseCursor(incoming);
  const last = known ? parseCursor(known) : null;
  if (!next || !last) return 'next';
  if (next.epoch === last.epoch && next.sequence <= last.sequence) return 'duplicate';
  if (previous && previous !== known) return 'gap';
  return 'next';
}
