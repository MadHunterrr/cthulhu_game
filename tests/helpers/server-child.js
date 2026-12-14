// The real server, started by tests/server/shutdown.test.js with fork(). On the test's message
// 'SIGINT' or 'SIGTERM' it gets that signal as from Ctrl+C or a service manager: on Windows a
// child process cannot be sent one, process.kill() ends it at once.
process.on('message', (signal) => {
  if (signal === 'SIGINT' || signal === 'SIGTERM') process.emit(signal);
});

await import('../../server/index.js');
