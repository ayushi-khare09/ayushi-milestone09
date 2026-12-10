/**
 * Outgoing email, used for password-reset links.
 *
 * Configure SMTP in the backend .env (never in a VITE_ variable):
 *   SMTP_HOST, SMTP_PORT (587 by default, 465 for implicit TLS), SMTP_USER, SMTP_PASS, MAIL_FROM
 *
 * Without SMTP settings nothing is sent. In development the caller may print the link in the
 * backend console instead, so the flow can still be tried on one machine.
 */
import nodemailer from 'nodemailer'

export function createMailer(env = process.env) {
  const host = env.SMTP_HOST?.trim() || ''
  const port = Number(env.SMTP_PORT ?? 587)
  const user = env.SMTP_USER?.trim() || ''
  const pass = env.SMTP_PASS ?? ''
  const from = env.MAIL_FROM?.trim() || user
  const configured = Boolean(host && from)
  const transport = configured ? nodemailer.createTransport({
    host,
    port,
    secure: env.SMTP_SECURE ? env.SMTP_SECURE === 'true' : port === 465,
    ...(user ? { auth: { user, pass } } : {}),
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 20000,
  }) : null

  return {
    configured,
    async send({ to, subject, text, html }) {
      if (!transport) throw Object.assign(new Error('Email delivery is not configured on this server.'), { status: 503 })
      await transport.sendMail({ from, to, subject, text, html })
    },
  }
}

const escapeHtml = (value) => String(value).replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`)

export function passwordResetEmail({ name, link, minutes }) {
  const subject = 'Reset your Stratum password'
  const text = `Hello ${name},\n\nWe received a request to reset the password of your Stratum account.\n\nOpen this link to choose a new password (it works once and expires in ${minutes} minutes):\n${link}\n\nIf you did not ask for this, you can ignore this email. Your password stays the same.\n`
  const html = `<p>Hello ${escapeHtml(name)},</p><p>We received a request to reset the password of your Stratum account.</p><p><a href="${escapeHtml(link)}">Choose a new password</a></p><p>The link works once and expires in ${minutes} minutes. If the button does not open, copy this address into your browser:<br>${escapeHtml(link)}</p><p>If you did not ask for this, you can ignore this email. Your password stays the same.</p>`
  return { subject, text, html }
}
