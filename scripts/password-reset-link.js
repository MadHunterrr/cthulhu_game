// npm run user:reset-link -- <name or email>
// Prints a one-time link that lets the account choose a new password, for a player who forgot
// theirs. Give it to them in person or in a private message: whoever has the link can take the
// account. It works once, for PASSWORD_RESET_TTL_MINUTES (60 by default); a new link replaces
// the old one. The link starts with PUBLIC_URL (see .env), or http://localhost:PORT without it.
import db from '../server/db/index.js';
import { config } from '../server/config.js';
import * as passwordReset from '../server/services/passwordReset.service.js';

const login = process.argv.slice(2).join(' ').trim();

const main = async () => {
  if (!login) {
    console.error('Usage: npm run user:reset-link -- <name or email>');
    return 2;
  }

  const account = await passwordReset.findAccount(login);
  if (!account) {
    console.error(`No account named "${login}" or with that email`);
    return 1;
  }

  const { token, expiresAt } = await passwordReset.createResetToken(account.id);
  console.log(`Password reset link for ${account.username}:`);
  console.log(passwordReset.resetLink(token));
  console.log(`It works once, until ${expiresAt.toLocaleString()}.`);
  if (!config.publicUrl) {
    console.log('PUBLIC_URL is not set: replace the start of the link with the address people open the site at.');
  }
  return 0;
};

main()
  .then((code) => { process.exitCode = code; })
  .catch((error) => {
    console.error('Failed to make the link:', error.message);
    process.exitCode = 1;
  })
  .finally(() => db.pool.end());
