import { isIP } from 'net';
import { config } from '../config.js';
import { logger } from './logger.js';
import { HTTP_STATUS } from './constants.js';

// Limits on attempts that guess a secret: passwords and room keys. They are counted in
// memory, per client address: a restart starts them over, and each server process counts
// on its own.

// Error code sent to the client (HTTP and socket) when it has to wait before trying again
export const TOO_MANY_ATTEMPTS = 'TOO_MANY_ATTEMPTS';

const MINUTE = 60 * 1000;
// Bounds the memory one attacker with many addresses can take: the oldest counts go first
const MAX_KEYS = 100000;

// Allows `max` attempts per key in a window that starts with the key's first attempt.
// After that the key waits for the window to end.
export const createLimiter = ({ max, windowMs }) => {
  const entries = new Map(); // key -> { count, resetAt }, oldest first

  setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of entries) {
      if (entry.resetAt <= now) entries.delete(key);
    }
  }, Math.min(windowMs, MINUTE)).unref();

  return {
    // Counts one attempt, before it is made: guesses sent all at once cannot slip in
    // while the first ones are still being checked. Over the limit, the attempt is not
    // counted and must not be made; retryAfter says in how many seconds the key may try again.
    take(key) {
      const now = Date.now();
      let entry = entries.get(key);
      if (!entry || entry.resetAt <= now) {
        entries.delete(key);
        if (entries.size >= MAX_KEYS) entries.delete(entries.keys().next().value);
        entry = { count: 0, resetAt: now + windowMs };
        entries.set(key, entry);
      }
      if (entry.count >= max) {
        return { allowed: false, retryAfter: Math.ceil((entry.resetAt - now) / 1000) };
      }
      entry.count++;
      return { allowed: true, retryAfter: 0 };
    },

    // An attempt that turned out not to be a wrong guess (the right password or key,
    // or a server error) does not count
    giveBack(key) {
      const entry = entries.get(key);
      if (entry && entry.count > 0) entry.count--;
    },

    reset(key) {
      entries.delete(key);
    }
  };
};

// How often one connection may send events, as token buckets: rates maps an event to
// { burst, perSecond }; a burst can be spent at once (a host moving every token together,
// a few dice in a row) and refills at perSecond. Events not in rates share defaultRate's
// bucket. Returns allow(event), which spends one token, or returns false when none is left.
export const createEventBudget = (rates, defaultRate) => {
  const buckets = new Map(); // event (or '*') -> { tokens, at }

  return (event) => {
    const key = Object.hasOwn(rates, event) ? event : '*';
    const rate = key === '*' ? defaultRate : rates[key];
    const now = Date.now();

    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { tokens: rate.burst, at: now };
      buckets.set(key, bucket);
    }
    bucket.tokens = Math.min(rate.burst, bucket.tokens + ((now - bucket.at) / 1000) * rate.perSecond);
    bucket.at = now;

    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
  };
};

// Takes an attempt from each [limiter, key] pair, or from none of them
export const takeAttempt = (pairs) => {
  const taken = [];
  for (const [limiter, key] of pairs) {
    const result = limiter.take(key);
    if (!result.allowed) {
      taken.forEach(([takenLimiter, takenKey]) => takenLimiter.giveBack(takenKey));
      return result;
    }
    taken.push([limiter, key]);
  }
  return { allowed: true, retryAfter: 0 };
};

export const giveBackAttempt = (pairs) => pairs.forEach(([limiter, key]) => limiter.giveBack(key));

export const limits = {
  // Wrong passwords for one account from one address
  loginAccount: createLimiter({ max: 5, windowMs: 15 * MINUTE }),
  // Wrong passwords for any accounts from one address
  loginAddress: createLimiter({ max: 20, windowMs: 15 * MINUTE }),
  // Registrations from one address (also used to find out which names are taken)
  register: createLimiter({ max: 20, windowMs: 60 * MINUTE }),
  // Wrong room keys from one address
  roomKey: createLimiter({ max: 20, windowMs: 15 * MINUTE }),
  // Password reset letters asked for from one address
  resetMail: createLimiter({ max: 5, windowMs: 60 * MINUTE }),
  // Password reset letters sent to one account (from any addresses): a mailbox is not flooded
  resetMailAccount: createLimiter({ max: 3, windowMs: 60 * MINUTE }),
  // Wrong or expired password reset links from one address
  resetLink: createLimiter({ max: 20, windowMs: 15 * MINUTE })
};

// A person usually has a whole IPv6 /64 network, so IPv6 addresses are counted per /64
const addressGroup = (address) => {
  const ip = address.replace(/%.*$/, '').replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, '');
  if (isIP(ip) !== 6 || ip === '::1') return ip.slice(0, 64);

  const [head, tail] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined
    ? left
    : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups.slice(0, 4).map((group) => parseInt(group, 16).toString(16)).join(':')}::/64`;
};

let warnedAboutProxy = false;

// The client's address. Behind TRUST_PROXY reverse proxies, it is the address the outermost
// of them saw: each proxy appends the address it got the request from to X-Forwarded-For.
// Without proxies that header is ignored, since a client can write anything in it.
const clientAddress = (remoteAddress, forwardedFor) => {
  let address = remoteAddress || '';

  if (forwardedFor && config.trustProxy > 0) {
    const forwarded = String(forwardedFor).split(',').map((part) => part.trim()).filter(Boolean);
    const chain = [address, ...forwarded.reverse()];
    address = chain[Math.min(config.trustProxy, chain.length - 1)];
  } else if (forwardedFor && !warnedAboutProxy) {
    warnedAboutProxy = true;
    logger.warn('Requests come with X-Forwarded-For, but TRUST_PROXY is not set. If the server ' +
      'is behind a reverse proxy, set TRUST_PROXY to the number of proxies: otherwise all ' +
      'clients share one limit on login and room key attempts.');
  }

  return addressGroup(address);
};

export const requestAddress = (req) =>
  clientAddress(req.socket?.remoteAddress, req.headers['x-forwarded-for']);

export const socketAddress = (socket) =>
  clientAddress(socket.handshake.address, socket.handshake.headers['x-forwarded-for']);

const waitText = (retryAfter) => `${Math.max(1, Math.ceil(retryAfter / 60))} min`;

export const tooManyAttemptsMessage = (retryAfter) =>
  `Too many attempts. Try again in ${waitText(retryAfter)}.`;

export const sendTooManyAttempts = (res, retryAfter) => {
  res.set('Retry-After', String(retryAfter));
  res.status(HTTP_STATUS.TOO_MANY_REQUESTS).json({
    error: tooManyAttemptsMessage(retryAfter),
    code: TOO_MANY_ATTEMPTS,
    retryAfter
  });
};
