// Stopping the server: Ctrl+C or SIGTERM stops it within moments, players connected or not;
// a stop that hangs on a request ends at a second Ctrl+C.
// Run: node tests/server/shutdown.test.js
import { fork } from 'child_process';
import { connect as tcpConnect } from 'net';
import { join } from 'path';
import { io } from 'socket.io-client';
import { ROOT, BASE, PORT, serverEnv, sleep, check, crash, finish, freshDatabase } from '../helpers/harness.js';

const CRLF = String.fromCharCode(13, 10);
const children = [];

const answers = async () => {
  try { return (await fetch(`${BASE}/health`)).ok; } catch { return false; }
};

// The server in a child process that takes signals from the test (see helpers/server-child.js)
async function startChild() {
  await freshDatabase();
  if (await answers()) throw new Error(`something already answers on port ${PORT}: stop it, or set TEST_PORT`);

  let output = '';
  const child = fork(join(ROOT, 'tests/helpers/server-child.js'), [], { cwd: ROOT, env: serverEnv({}), silent: true });
  children.push(child);
  child.stdout.on('data', (data) => { output += data; });
  child.stderr.on('data', (data) => { output += data; });
  child.output = () => output;
  child.exited = new Promise((resolve) => child.once('exit', (code) => resolve({ code, at: Date.now() })));

  for (let i = 0; i < 75; i++) {
    if (child.exitCode !== null) throw new Error(`the server stopped:\n${output.slice(-1500)}`);
    if (await answers()) return child;
    await sleep(200);
  }
  throw new Error('the server did not start');
}

// Sends the signal and waits up to ms for the server to end: { code, ms } or null
async function signal(child, name, ms = 5000) {
  const sentAt = Date.now();
  child.send(name);
  const end = await Promise.race([child.exited, sleep(ms).then(() => null)]);
  return end && { code: end.code, ms: end.at - sentAt };
}

async function req(method, path, { body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return res.json().catch(() => ({}));
}

try {
  // ---- a player in a room ----
  let server = await startChild();
  await req('POST', '/auth/register', { body: { username: 'keeper', email: 'keeper@test.local', password: 'secret123' } });
  const { token } = await req('POST', '/auth/login', { body: { username: 'keeper', password: 'secret123' } });
  const { room } = await req('POST', '/rooms', { token, body: { name: 'Last Room' } });
  const player = io(BASE, { auth: { token }, transports: ['websocket'], forceNew: true, reconnection: false });
  await new Promise((resolve, reject) => { player.once('connect', resolve); player.once('connect_error', reject); });
  const inRoom = new Promise((resolve) => player.once('room:state', resolve));
  player.emit('room:join', { roomId: room.id });
  await inRoom;
  const disconnected = new Promise((resolve) => player.once('disconnect', resolve));

  let end = await signal(server, 'SIGINT');
  check('S1 Ctrl+C stops the server with a player in a room', end?.code === 0 && end.ms < 3000, JSON.stringify(end));
  check('S2 ... the player\'s connection is closed', await Promise.race([disconnected.then(() => true), sleep(1000).then(() => false)]));
  check('S3 ... it says so, with no errors on the way', server.output().includes('Server closed') && !server.output().includes('[ERROR]'), server.output().slice(-800));
  check('S4 ... and the port is free', !(await answers()));
  player.close();

  // ---- nobody connected, a service manager's SIGTERM ----
  server = await startChild();
  end = await signal(server, 'SIGTERM');
  check('S5 SIGTERM stops it too', end?.code === 0 && end.ms < 3000, JSON.stringify(end));

  // ---- a request that never ends keeps the stop waiting: a second Ctrl+C ends it ----
  server = await startChild();
  const hanging = tcpConnect(PORT, 'localhost');
  await new Promise((resolve) => hanging.once('connect', resolve));
  hanging.on('error', () => {});
  hanging.write(`GET /health HTTP/1.1${CRLF}Host: localhost${CRLF}`);
  await sleep(200);
  end = await signal(server, 'SIGINT', 1500);
  check('S6 a request half sent keeps the first Ctrl+C waiting', end === null, JSON.stringify(end));
  end = await signal(server, 'SIGINT');
  check('S7 the second Ctrl+C stops it at once', end?.code === 1 && end.ms < 1500, JSON.stringify(end));
  check('S8 ... saying why', server.output().includes('SIGINT received again, stopping now'), server.output().slice(-500));
  hanging.destroy();
} catch (e) {
  crash(e);
} finally {
  for (const child of children) if (child.exitCode === null) child.kill();
  await finish();
}
