/**
 * supertest serves the app with `app.listen(0)`, which binds every interface,
 * then connects to 127.0.0.1 on that port. On macOS another local server that
 * already holds 127.0.0.1 on the same ephemeral port wins that connection, so
 * a test randomly got someone else's 401 or a "Parse Error: Expected HTTP/".
 *
 * Test servers therefore bind the loopback address itself, so the port is
 * ours. supertest reads the port straight after `listen(0)`, and
 * `listen(0, '127.0.0.1')` only binds after an async address lookup, so the
 * socket is bound up front on a TCP handle and handed to `listen`.
 */
import http from 'http';

const listen = http.Server.prototype.listen;

function loopbackHandle(): unknown | null {
  try {
    const { TCP, constants } = (process as any).binding('tcp_wrap');
    const handle = new TCP(constants.SERVER);
    return handle.bind('127.0.0.1', 0) === 0 ? handle : null;
  } catch {
    return null;
  }
}

http.Server.prototype.listen = function loopbackListen(this: http.Server, ...args: any[]) {
  if (args[0] === 0 && (args.length === 1 || typeof args[1] === 'function')) {
    const handle = loopbackHandle();
    if (handle) return (listen as any).call(this, handle, ...args.slice(1));
  }
  return (listen as any).apply(this, args);
} as typeof listen;
