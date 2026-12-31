import nodemailer from 'nodemailer';

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[character]);
}

function buildMessage(emailConfig, recipient, actionUrl, purpose) {
  const safeUrl = escapeHtml(actionUrl);
  const sender = `${emailConfig.emailFromName} <${emailConfig.emailFrom}>`;
  const isVerification = purpose === 'verification';
  const subject = isVerification ? 'Verify your Velmora email' : 'Reset your Velmora password';
  const introduction = isVerification
    ? 'Verify your email address to activate your Velmora account.'
    : 'We received a request to reset your Velmora password.';
  const actionLabel = isVerification ? 'Verify your email' : 'Reset your password';
  const expiration = isVerification ? '24 hours' : '30 minutes';
  return {
    from: sender,
    to: recipient,
    subject,
    text: `${introduction}\n\nUse this link within ${expiration}:\n${actionUrl}\n\nIf you did not request this, you can ignore this email.`,
    html: `<p>${introduction}</p><p><a href="${safeUrl}">${actionLabel}</a></p><p>This link expires in ${expiration}. If you did not request this, you can ignore this email.</p>`
  };
}

export function createSmtpTransport(emailConfig) {
  if (emailConfig.emailProvider !== 'smtp') return null;
  return nodemailer.createTransport({
    host: emailConfig.smtpHost,
    port: emailConfig.smtpPort,
    secure: emailConfig.smtpSecure,
    ...(emailConfig.smtpUser ? { auth: { user: emailConfig.smtpUser, pass: emailConfig.smtpPassword } } : {})
  });
}

export function createEmailService(
  emailConfig,
  { fetchImpl = globalThis.fetch, smtpTransport = createSmtpTransport(emailConfig) } = {}
) {
  return async function sendAccountEmail(recipient, actionUrl, purpose = 'password-reset') {
    const message = buildMessage(emailConfig, recipient, actionUrl, purpose);
    if (emailConfig.emailProvider === 'smtp') {
      if (!smtpTransport) throw new Error('SMTP email transport is not available.');
      await smtpTransport.sendMail(message);
      return;
    }

    if (emailConfig.emailProvider === 'resend') {
      const response = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${emailConfig.resendApiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          from: message.from,
          to: [message.to],
          subject: message.subject,
          text: message.text,
          html: message.html
        }),
        signal: AbortSignal.timeout(10000)
      });
      if (!response.ok) throw new Error(`Resend rejected the email request (${response.status}).`);
      return;
    }

    if (emailConfig.emailProvider === 'postmark') {
      const response = await fetchImpl('https://api.postmarkapp.com/email', {
        method: 'POST',
        headers: {
          'X-Postmark-Server-Token': emailConfig.postmarkServerToken,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          From: message.from,
          To: message.to,
          Subject: message.subject,
          TextBody: message.text,
          HtmlBody: message.html,
          MessageStream: 'outbound'
        }),
        signal: AbortSignal.timeout(10000)
      });
      if (!response.ok) throw new Error(`Postmark rejected the email request (${response.status}).`);
      return;
    }

    throw new Error('Password recovery email delivery is not configured.');
    };
}
