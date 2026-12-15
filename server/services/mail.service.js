// Mail: password reset links people ask for themselves. Off unless SMTP_HOST, MAIL_FROM and
// PUBLIC_URL are set (a link to localhost would be of no use in someone's mailbox).
import { config } from '../config.js';
import { logger } from '../utils/logger.js';

let transport = null;

export const mailEnabled = () => Boolean(config.mail.host && config.mail.from && config.publicUrl);

const getTransport = async () => {
  if (!transport) {
    const { default: nodemailer } = await import('nodemailer');
    const { host, port, secure, user, password } = config.mail;
    transport = nodemailer.createTransport({
      host,
      port,
      secure,
      ...(user ? { auth: { user, pass: password } } : {})
    });
  }
  return transport;
};

const LINK_TEXT = {
  subject: 'Password reset / Скидання пароля',
  body: (username, link, minutes) => [
    `Hello, ${username}.`,
    '',
    'Someone asked to reset the password of your account. To choose a new password, open:',
    link,
    `The link works once, for ${minutes} minutes. If you did not ask for it, ignore this letter.`,
    '',
    '---',
    '',
    `Вітаємо, ${username}.`,
    '',
    'Хтось попросив скинути пароль вашого облікового запису. Щоб задати новий пароль, відкрийте:',
    link,
    `Посилання діє один раз, ${minutes} хв. Якщо ви не просили, просто проігноруйте цей лист.`
  ].join('\n')
};

export const sendResetLink = async ({ username, email }, link) => {
  const mailer = await getTransport();
  await mailer.sendMail({
    from: config.mail.from,
    to: email,
    subject: LINK_TEXT.subject,
    text: LINK_TEXT.body(username, link, config.passwordReset.ttlMinutes)
  });
  logger.info('Password reset link mailed:', { username });
};
