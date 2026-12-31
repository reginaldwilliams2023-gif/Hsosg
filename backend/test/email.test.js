import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmailService } from '../src/email.js';

const commonConfig = {
  emailFrom: 'no-reply@example.com',
  emailFromName: 'Velmora'
};

test('Resend sends a text and HTML reset email through its API', async () => {
  let request;
  const sendEmail = createEmailService({
    ...commonConfig,
    emailProvider: 'resend',
    resendApiKey: 'test-api-key'
  }, {
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true };
    }
  });

  await sendEmail('member@example.com', 'https://velmora.example/?resetToken=token');
  const message = JSON.parse(request.options.body);
  assert.equal(request.url, 'https://api.resend.com/emails');
  assert.equal(request.options.headers.Authorization, 'Bearer test-api-key');
  assert.deepEqual(message.to, ['member@example.com']);
  assert.match(message.text, /resetToken=token/);
  assert.match(message.html, /resetToken=token/);
});

test('verification emails use the configured provider and verification copy', async () => {
  let request;
  const sendEmail = createEmailService({
    ...commonConfig,
    emailProvider: 'resend',
    resendApiKey: 'test-api-key'
  }, {
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true };
    }
  });

  await sendEmail('member@example.com', 'https://velmora.example/?verifyToken=token', 'verification');
  const message = JSON.parse(request.options.body);
  assert.equal(message.subject, 'Verify your Velmora email');
  assert.match(message.text, /activate your Velmora account/);
  assert.match(message.html, /verify your email/i);
  assert.match(message.text, /24 hours/);
});

test('Postmark sends reset email fields with its server token', async () => {
  let request;
  const sendEmail = createEmailService({
    ...commonConfig,
    emailProvider: 'postmark',
    postmarkServerToken: 'test-postmark-token'
  }, {
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true };
    }
  });

  await sendEmail('member@example.com', 'https://velmora.example/?resetToken=token');
  const message = JSON.parse(request.options.body);
  assert.equal(request.url, 'https://api.postmarkapp.com/email');
  assert.equal(request.options.headers['X-Postmark-Server-Token'], 'test-postmark-token');
  assert.equal(message.To, 'member@example.com');
  assert.match(message.TextBody, /resetToken=token/);
});

test('SMTP sends the reset message using the configured transport', async () => {
  let message;
  const sendEmail = createEmailService({
    ...commonConfig,
    emailProvider: 'smtp'
  }, {
    smtpTransport: {
      async sendMail(value) {
        message = value;
      }
    }
  });

  await sendEmail('member@example.com', 'https://velmora.example/?resetToken=token');
  assert.equal(message.to, 'member@example.com');
  assert.equal(message.from, 'Velmora <no-reply@example.com>');
  assert.match(message.text, /resetToken=token/);
});

test('email delivery errors are surfaced to the caller', async () => {
  const sendEmail = createEmailService({
    ...commonConfig,
    emailProvider: 'resend',
    resendApiKey: 'test-api-key'
  }, {
    fetchImpl: async () => ({ ok: false, status: 503 })
  });

  await assert.rejects(
    sendEmail('member@example.com', 'https://velmora.example/?resetToken=token'),
    /Resend rejected the email request \(503\)/
  );
});
