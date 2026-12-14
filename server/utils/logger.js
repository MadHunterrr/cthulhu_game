// LOG_LEVEL in .env: error, warn, info (the default) or debug. Debug adds every database
// query, token move and dice roll.
const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };

// Read on each message: this module may load before .env does
const currentLevel = () => {
  const configured = String(process.env.LOG_LEVEL || '').toLowerCase();
  return Object.hasOwn(LEVELS, configured) ? LEVELS[configured] : LEVELS.info;
};

const write = (name, print) => (message, ...args) => {
  if (LEVELS[name] <= currentLevel()) {
    print(`[${name.toUpperCase()}] ${new Date().toISOString()} -`, message, ...args);
  }
};

export const logger = {
  error: write('error', console.error),
  warn: write('warn', console.warn),
  info: write('info', console.log),
  debug: write('debug', console.debug)
};
