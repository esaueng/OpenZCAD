/**
 * Preloaded (`node --import`) into the agent bridge under test. Any network
 * use — an outbound socket, a DNS lookup, a listener, fetch — is reported
 * on stderr and refused, so the end-to-end test can prove the server stayed
 * off the network for a whole session.
 *
 * Live mode (`--live`) must reach its relay and nothing else: with
 * `OPENZCAD_TRIPWIRE_ALLOW=<host>:<port>` set, a TCP connection to exactly
 * that loopback host and port passes, and everything else still trips.
 */
import dns from 'node:dns';
import net from 'node:net';
import process from 'node:process';

function trip(what) {
  process.stderr.write(`NETWORK-TRIPWIRE ${what}\n`);
  throw new Error(`network use refused by test: ${what}`);
}

const allowed = process.env.OPENZCAD_TRIPWIRE_ALLOW ?? '';
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

/** `host:port` of a `Socket#connect` call, whichever form it takes. */
function target(args) {
  let options = args[0];
  // `net.connect` hands the socket its normalized `[options, callback]`.
  if (Array.isArray(options)) options = options[0];
  if (typeof options === 'number' || typeof options === 'string')
    return typeof args[1] === 'string'
      ? `${args[1]}:${options}`
      : `localhost:${options}`;
  if (options && typeof options === 'object') {
    if (options.path) return `pipe:${options.path}`;
    return `${options.host ?? 'localhost'}:${options.port}`;
  }
  return 'unknown';
}

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guardedConnect(...args) {
  const where = target(args);
  const host = where.slice(0, where.lastIndexOf(':'));
  if (allowed && where === allowed && LOOPBACK.has(host)) {
    process.stderr.write(`NETWORK-ALLOWED ${where}\n`);
    return connect.apply(this, args);
  }
  trip(`net.Socket.connect ${where}`);
};
net.Server.prototype.listen = function listen() {
  trip('net.Server.listen');
};
dns.lookup = () => trip('dns.lookup');
dns.promises.lookup = async () => trip('dns.promises.lookup');
globalThis.fetch = async () => trip('fetch');
