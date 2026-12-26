// Stands between the app under test and the local API, for the iOS UI tests only, and can make chosen
// requests fail the way a restaurant's network does. Everything else passes through unchanged, the
// event stream included. The app itself knows nothing about it: it is only given another address.
import { createServer, request } from 'node:http';

/**
 * A rule matches "METHOD /path?query" against a pattern, until it is cleared.
 *   refuse  the request never reaches the server; the connection closes without an answer
 *   lose    the server does what was asked, and its answer never arrives
 *   hold    the server does what was asked, and its answer arrives once the rules are cleared
 */
export function startFaultProxy({ port, apiPort, log = () => {} }) {
  let rules = [];
  let held = [];
  const server = createServer((req, res) => {
    const line = `${req.method} ${req.url}`;
    const rule = rules.find((r) => r.pattern.test(line));
    if (rule) log(`${rule.how}: ${req.method} ${req.url.split('?')[0]}`);
    if (rule?.how === 'refuse') {
      req.resume();
      req.on('end', () => req.socket.destroy());
      return;
    }
    const up = request({ host: '127.0.0.1', port: apiPort, method: req.method, path: req.url, headers: req.headers }, (answer) => {
      if (rule?.how === 'lose') {
        answer.resume();
        answer.on('end', () => req.socket.destroy());
        return;
      }
      const pass = () => {
        res.writeHead(answer.statusCode, answer.headers);
        res.flushHeaders();
        answer.pipe(res);
      };
      if (rule?.how === 'hold' && rules.includes(rule)) held.push(pass);
      else pass();
      // The server went away in the middle of an answer: the app must see that, not a quiet end.
      answer.on('aborted', () => res.destroy());
      answer.on('error', () => res.destroy());
    });
    up.on('error', () => req.socket.destroy());
    res.on('close', () => up.destroy());
    req.pipe(up);
  });
  // The event stream stays open for as long as the app shows a kitchen.
  server.requestTimeout = 0;
  return new Promise((resolve) =>
    server.listen(port, '127.0.0.1', () =>
      resolve({
        fail(pattern, how) {
          if (!['refuse', 'lose', 'hold'].includes(how)) throw new Error(`Unknown fault "${how}"`);
          rules.push({ pattern: new RegExp(pattern), how });
        },
        clear() {
          rules = [];
          const waiting = held;
          held = [];
          for (const pass of waiting) pass();
        },
        close() {
          server.close();
          server.closeAllConnections();
        },
      }),
    ),
  );
}
