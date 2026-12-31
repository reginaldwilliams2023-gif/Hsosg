import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { asyncRoute } from '../async-route.js';
import { config } from '../config.js';
import { pool, withTransaction } from '../db.js';
import {
  requireCsrf,
  requireUser,
  validateBusinessName,
  validateDisplayName,
  validateEmail,
  validatePassword
} from '../middleware.js';
import {
  createCsrfToken,
  createEmailVerificationToken,
  createPasswordResetToken,
  hashPassword,
  hashEmailVerificationToken,
  hashPasswordResetToken,
  verifyPassword
} from '../security.js';
import { createEmailService, createSmtpTransport } from '../email.js';

const router = Router();
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many sign-in attempts. Please try again later.' }
});
const passwordResetLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many password recovery requests. Please try again later.' }
});
const emailVerificationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many email verification requests. Please try again later.' }
});
const passwordResetMessage = 'If an account matches that email, a password reset link will be sent shortly.';
const emailVerificationMessage = 'If an unverified account matches that email, a verification link will be sent shortly.';
const sendAccountEmail = createEmailService(config, {
  smtpTransport: createSmtpTransport(config)
});

function regenerateSession(request, values) {
  return new Promise((resolve, reject) => {
    request.session.regenerate((error) => {
      if (error) {
        reject(error);
        return;
      }
      Object.assign(request.session, values);
      request.session.save((saveError) => saveError ? reject(saveError) : resolve());
    });
  });
}

router.get('/csrf', (request, response) => {
  if (!request.session.csrfToken) {
    request.session.csrfToken = createCsrfToken();
  }
  response.json({ csrfToken: request.session.csrfToken });
});

router.get('/me', asyncRoute(async (request, response) => {
  if (!request.session.userId) {
    response.json({ user: null });
    return;
  }

  const result = await pool.query(
    `SELECT u.id, u.email, u.display_name AS "displayName", u.account_type AS "accountType",
            u.is_admin AS "isAdmin", u.email_verified_at IS NOT NULL AS "emailVerified",
            v.business_name AS "businessName", v.status AS "vendorStatus",
            u.created_at AS "createdAt"
     FROM users u LEFT JOIN vendor_profiles v ON v.user_id = u.id
     WHERE u.id = $1`,
    [request.session.userId]
  );
  if (!result.rowCount) {
    request.session.userId = null;
    response.json({ user: null });
    return;
  }
  response.json({ user: result.rows[0] });
}));

router.patch('/me', requireCsrf, requireUser, asyncRoute(async (request, response) => {
  const displayName = typeof request.body.displayName === 'string' ? request.body.displayName.trim() : '';
  const businessName = typeof request.body.businessName === 'string' ? request.body.businessName.trim() : '';
  if (!validateDisplayName(displayName)
    || (request.body.businessName !== undefined && !validateBusinessName(businessName))) {
    response.status(400).json({ error: 'Enter a valid name and, for vendor accounts, a valid business name.' });
    return;
  }

  const result = await withTransaction(async (client) => {
    const account = await client.query(
      `SELECT account_type FROM users WHERE id = $1 FOR UPDATE`,
      [request.session.userId]
    );
    if (!account.rowCount) return null;
    if (account.rows[0].account_type === 'customer' && request.body.businessName !== undefined) {
      return false;
    }
    if (account.rows[0].account_type === 'vendor' && request.body.businessName === undefined) {
      return false;
    }

    await client.query(
      'UPDATE users SET display_name = $2, updated_at = NOW() WHERE id = $1',
      [request.session.userId, displayName]
    );
    if (account.rows[0].account_type === 'vendor') {
      const vendorUpdate = await client.query(
        'UPDATE vendor_profiles SET business_name = $2, updated_at = NOW() WHERE user_id = $1',
        [request.session.userId, businessName]
      );
      if (!vendorUpdate.rowCount) {
        throw new Error('Vendor profile was missing while updating account details.');
      }
    }
    const updated = await client.query(
      `SELECT u.id, u.email, u.display_name AS "displayName", u.account_type AS "accountType",
              u.is_admin AS "isAdmin", u.email_verified_at IS NOT NULL AS "emailVerified",
             v.business_name AS "businessName", v.status AS "vendorStatus",
              u.created_at AS "createdAt"
       FROM users u LEFT JOIN vendor_profiles v ON v.user_id = u.id
       WHERE u.id = $1`,
      [request.session.userId]
    );
    return updated.rows[0] || null;
  });
  if (result === false) {
    response.status(400).json({ error: 'The submitted profile fields do not match this account type.' });
    return;
  }
  if (!result) {
    response.status(401).json({ error: 'Your account is no longer available. Sign in again.' });
    return;
  }
  response.json({ user: result });
}));

router.patch('/password', requireCsrf, requireUser, asyncRoute(async (request, response) => {
  const currentPassword = typeof request.body.currentPassword === 'string' ? request.body.currentPassword : '';
  const newPassword = request.body.newPassword;
  if (!currentPassword || currentPassword.length > 128 || !validatePassword(newPassword)) {
    response.status(400).json({ error: 'Enter your current password and a new password of at least 12 characters.' });
    return;
  }

  const account = await pool.query(
    'SELECT password_hash FROM users WHERE id = $1',
    [request.session.userId]
  );
  if (!account.rowCount) {
    response.status(401).json({ error: 'Your account is no longer available. Sign in again.' });
    return;
  }
  if (!await verifyPassword(currentPassword, account.rows[0].password_hash)) {
    response.status(400).json({ error: 'Your current password is incorrect.' });
    return;
  }

  const passwordHash = await hashPassword(newPassword);
  const updated = await withTransaction(async (client) => {
    const result = await client.query(
      `UPDATE users SET password_hash = $2, updated_at = NOW()
       WHERE id = $1 AND password_hash = $3 RETURNING id`,
      [request.session.userId, passwordHash, account.rows[0].password_hash]
    );
    if (!result.rowCount) return false;
    await client.query('DELETE FROM password_reset_tokens WHERE user_id = $1', [request.session.userId]);
    await client.query(
      `DELETE FROM user_sessions
       WHERE sess ->> 'userId' = $1 AND sid <> $2`,
      [request.session.userId, request.sessionID]
    );
    return true;
  });
  if (!updated) {
    response.status(409).json({ error: 'Your password changed in another session. Sign in again.' });
    return;
  }

  const storeKey = request.session.storeKey;
  await regenerateSession(request, {
    userId: request.session.userId,
    storeKey,
    csrfToken: createCsrfToken()
  });
  response.json({
    message: 'Your password has been updated. Other active sessions have been signed out.',
    csrfToken: request.session.csrfToken
  });
}));

router.post('/email-verification-requests', emailVerificationLimiter, requireCsrf, asyncRoute(async (request, response) => {
  const email = typeof request.body.email === 'string' ? request.body.email.trim().toLowerCase() : '';
  if (!validateEmail(email)) {
    response.status(400).json({ error: 'Enter a valid email address.' });
    return;
  }
  if (config.emailProvider === 'none') {
    response.status(503).json({ error: 'Email delivery is not configured yet.' });
    return;
  }

  const account = await pool.query(
    'SELECT id FROM users WHERE email = $1 AND email_verified_at IS NULL',
    [email]
  );
  if (account.rowCount) {
    const userId = account.rows[0].id;
    const token = createEmailVerificationToken();
    const tokenHash = hashEmailVerificationToken(token);
    const shouldSend = await withTransaction(async (client) => {
      await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);
      const recent = await client.query(
        `SELECT 1 FROM email_verification_tokens
         WHERE user_id = $1 AND created_at > NOW() - INTERVAL '1 minute'
         LIMIT 1`,
        [userId]
      );
      if (recent.rowCount) return false;

      await client.query(
        'DELETE FROM email_verification_tokens WHERE user_id = $1 OR expires_at <= NOW() OR used_at IS NOT NULL',
        [userId]
      );
      await client.query(
        `INSERT INTO email_verification_tokens (token_hash, user_id, expires_at)
         VALUES ($1, $2, NOW() + INTERVAL '24 hours')`,
        [tokenHash, userId]
      );
      return true;
    });

    if (shouldSend) {
      if (allowLocalDevelopmentRegistration) {
        response.status(201).json({ message: 'Your local development account was created.' });
        return;
      }

      const verificationUrl = new URL('/', config.publicAppUrl);
      verificationUrl.searchParams.set('verifyToken', token);
      try {
        await sendAccountEmail(email, verificationUrl.href, 'verification');
      } catch (error) {
        console.error(
          'Email verification delivery failed.',
          error instanceof Error ? error.message : 'Unknown email delivery error.'
        );
        await pool.query('DELETE FROM email_verification_tokens WHERE token_hash = $1', [tokenHash]);
      }
    }
  }

  response.status(202).json({ message: emailVerificationMessage });
}));

router.post('/email-verifications', emailVerificationLimiter, requireCsrf, asyncRoute(async (request, response) => {
  const token = typeof request.body.token === 'string' ? request.body.token : '';
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
    response.status(400).json({ error: 'The verification link is invalid or expired. Request a new one.' });
    return;
  }

  const tokenHash = hashEmailVerificationToken(token);
  const user = await withTransaction(async (client) => {
    const verification = await client.query(
      `SELECT u.id
       FROM email_verification_tokens t JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = $1 AND t.expires_at > NOW() AND t.used_at IS NULL
       FOR UPDATE OF t, u`,
      [tokenHash]
    );
    if (!verification.rowCount) return null;

    const userId = verification.rows[0].id;
    await client.query(
      'UPDATE users SET email_verified_at = COALESCE(email_verified_at, NOW()) WHERE id = $1',
      [userId]
    );
    await client.query(
      'UPDATE email_verification_tokens SET used_at = NOW() WHERE token_hash = $1',
      [tokenHash]
    );
    await client.query(
      'DELETE FROM email_verification_tokens WHERE user_id = $1 AND token_hash <> $2',
      [userId, tokenHash]
    );
    const account = await client.query(
      `SELECT u.id, u.email, u.display_name AS "displayName", u.account_type AS "accountType",
              u.is_admin AS "isAdmin", TRUE AS "emailVerified",
              v.business_name AS "businessName", v.status AS "vendorStatus",
              u.created_at AS "createdAt"
       FROM users u LEFT JOIN vendor_profiles v ON v.user_id = u.id
       WHERE u.id = $1`,
      [userId]
    );
    return account.rows[0] || null;
  });
  if (!user) {
    response.status(400).json({ error: 'The verification link is invalid or expired. Request a new one.' });
    return;
  }

  const storeKey = request.session.storeKey;
  await regenerateSession(request, {
    userId: user.id,
    storeKey,
    csrfToken: createCsrfToken()
  });
  response.json({ user, csrfToken: request.session.csrfToken });
}));

router.post('/password-reset-requests', passwordResetLimiter, requireCsrf, asyncRoute(async (request, response) => {
  const email = typeof request.body.email === 'string' ? request.body.email.trim().toLowerCase() : '';
  if (!validateEmail(email)) {
    response.status(400).json({ error: 'Enter a valid email address.' });
    return;
  }
  if (config.emailProvider === 'none') {
    response.status(503).json({ error: 'Password recovery email delivery is not configured yet.' });
    return;
  }

  const account = await pool.query('SELECT id FROM users WHERE email = $1', [email]);
  if (account.rowCount) {
    const userId = account.rows[0].id;
    const token = createPasswordResetToken();
    const tokenHash = hashPasswordResetToken(token);
    const shouldSend = await withTransaction(async (client) => {
      await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);
      const recent = await client.query(
        `SELECT 1 FROM password_reset_tokens
         WHERE user_id = $1 AND created_at > NOW() - INTERVAL '1 minute'
         LIMIT 1`,
        [userId]
      );
      if (recent.rowCount) return false;

      await client.query(
        'DELETE FROM password_reset_tokens WHERE user_id = $1 OR expires_at <= NOW() OR used_at IS NOT NULL',
        [userId]
      );
      await client.query(
        `INSERT INTO password_reset_tokens (token_hash, user_id, expires_at)
         VALUES ($1, $2, NOW() + INTERVAL '30 minutes')`,
        [tokenHash, userId]
      );
      return true;
    });

    if (shouldSend) {
      const resetUrl = new URL('/', config.publicAppUrl);
      resetUrl.searchParams.set('resetToken', token);
      try {
        await sendAccountEmail(email, resetUrl.href);
      } catch (error) {
        console.error(
          'Password recovery email delivery failed.',
          error instanceof Error ? error.message : 'Unknown email delivery error.'
        );
        await pool.query('DELETE FROM password_reset_tokens WHERE token_hash = $1', [tokenHash]);
      }
    }
  }

  response.status(202).json({ message: passwordResetMessage });
}));

router.post('/password-resets', passwordResetLimiter, requireCsrf, asyncRoute(async (request, response) => {
  const token = typeof request.body.token === 'string' ? request.body.token : '';
  const password = request.body.password;
  if (!/^[A-Za-z0-9_-]{43}$/.test(token) || !validatePassword(password)) {
    response.status(400).json({ error: 'The reset link is invalid or expired. Request a new password reset link.' });
    return;
  }

  const tokenHash = hashPasswordResetToken(token);
  const passwordHash = await hashPassword(password);
  const userId = await withTransaction(async (client) => {
    const resetToken = await client.query(
      `SELECT user_id FROM password_reset_tokens
       WHERE token_hash = $1 AND expires_at > NOW() AND used_at IS NULL
       FOR UPDATE`,
      [tokenHash]
    );
    if (!resetToken.rowCount) return null;

    const id = resetToken.rows[0].user_id;
    const updated = await client.query(
      'UPDATE users SET password_hash = $2, updated_at = NOW() WHERE id = $1',
      [id, passwordHash]
    );
    if (!updated.rowCount) return null;
    await client.query(
      'UPDATE password_reset_tokens SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL',
      [id]
    );
    await client.query(
      `DELETE FROM user_sessions WHERE sess ->> 'userId' = $1`,
      [id]
    );
    return id;
  });
  if (!userId) {
    response.status(400).json({ error: 'The reset link is invalid or expired. Request a new password reset link.' });
    return;
  }

  await regenerateSession(request, {
    storeKey: request.session.storeKey,
    csrfToken: createCsrfToken()
  });
  response.json({
    message: 'Your password has been changed. Sign in with your new password.',
    csrfToken: request.session.csrfToken
  });
}));

router.post('/register', authLimiter, requireCsrf, asyncRoute(async (request, response) => {
  const email = typeof request.body.email === 'string' ? request.body.email.trim().toLowerCase() : '';
  const displayName = typeof request.body.displayName === 'string' ? request.body.displayName.trim() : '';
  const accountType = request.body.accountType === undefined ? 'customer' : request.body.accountType;
  const businessName = typeof request.body.businessName === 'string' ? request.body.businessName.trim() : '';
  const password = request.body.password;

  if (!validateEmail(email)
    || !validateDisplayName(displayName)
    || !validatePassword(password)
    || !['customer', 'vendor'].includes(accountType)
    || (accountType === 'vendor' && !validateBusinessName(businessName))
    || (accountType === 'customer' && request.body.businessName !== undefined)) {
    response.status(400).json({
      error: 'Enter a valid account type, email, name, and password. Vendor accounts also require a business name.'
    });
    return;
  }
  const allowLocalDevelopmentRegistration = config.nodeEnv === 'development'
    && config.emailProvider === 'none';
  if (config.emailProvider === 'none' && !allowLocalDevelopmentRegistration) {
    response.status(503).json({ error: 'Email verification is not configured. Please try again later.' });
    return;
  }

  const passwordHash = await hashPassword(password);
  const token = createEmailVerificationToken();
  const tokenHash = hashEmailVerificationToken(token);
  let user;
  try {
    user = await withTransaction(async (client) => {
      const result = await client.query(
        `INSERT INTO users (email, display_name, password_hash, account_type, email_verified_at)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, email, display_name AS "displayName", account_type AS "accountType",
                   is_admin AS "isAdmin",
                   created_at AS "createdAt"`,
        [
          email,
          displayName,
          passwordHash,
          accountType,
          allowLocalDevelopmentRegistration ? new Date() : null
        ]
      );
      const newUser = result.rows[0];
      if (accountType === 'vendor') {
        const vendor = await client.query(
          `INSERT INTO vendor_profiles (user_id, business_name)
           VALUES ($1, $2)
           RETURNING business_name AS "businessName", status AS "vendorStatus"`,
          [newUser.id, businessName]
        );
        Object.assign(newUser, vendor.rows[0]);
      }
      await client.query(
        `INSERT INTO email_verification_tokens (token_hash, user_id, expires_at)
         VALUES ($1, $2, NOW() + INTERVAL '24 hours')`,
        [tokenHash, newUser.id]
      );
      return newUser;
    });
  } catch (error) {
    if (error.code === '23505') {
      response.status(409).json({ error: 'An account with that email already exists.' });
      return;
    }
    throw error;
  }

  if (allowLocalDevelopmentRegistration) {
    response.status(201).json({ message: 'Your local development account was created.' });
    return;
  }

  const verificationUrl = new URL('/', config.publicAppUrl);
  verificationUrl.searchParams.set('verifyToken', token);
  try {
    await sendAccountEmail(email, verificationUrl.href, 'verification');
  } catch (error) {
    await pool.query('DELETE FROM users WHERE id = $1', [user.id]);
    console.error(
      'Email verification delivery failed during registration.',
      error instanceof Error ? error.message : 'Unknown email delivery error.'
    );
    response.status(503).json({ error: 'We could not send the verification email. Please try registering again later.' });
    return;
  }
  response.status(201).json({ message: 'Your account was created. Verify your email to finish signing in.' });
}));

router.post('/login', authLimiter, requireCsrf, asyncRoute(async (request, response) => {
  const email = typeof request.body.email === 'string' ? request.body.email.trim().toLowerCase() : '';
  const password = request.body.password;
  if (!validateEmail(email) || typeof password !== 'string' || password.length > 128) {
    response.status(400).json({ error: 'Enter a valid email and password.' });
    return;
  }

  const result = await pool.query(
    `SELECT u.id, u.email, u.display_name AS "displayName", u.account_type AS "accountType",
            u.is_admin AS "isAdmin", u.email_verified_at IS NOT NULL AS "emailVerified",
            u.password_hash, v.business_name AS "businessName", v.status AS "vendorStatus",
            u.created_at AS "createdAt"
     FROM users u LEFT JOIN vendor_profiles v ON v.user_id = u.id
     WHERE u.email = $1`,
    [email]
  );
  const user = result.rows[0];
  const validPassword = user
    ? await verifyPassword(password, user.password_hash)
    : await hashPassword(password).then(() => false);

  if (!user || !validPassword) {
    response.status(401).json({ error: 'Email or password is incorrect.' });
    return;
  }
  if (!user.emailVerified) {
    response.status(403).json({ error: 'Verify your email before signing in. You can request another verification link.' });
    return;
  }

  const storeKey = request.session.storeKey;
  const {
    id,
    email: userEmail,
    displayName,
    accountType,
    isAdmin,
    businessName,
    vendorStatus,
    createdAt
  } = user;
  const publicUser = {
    id,
    email: userEmail,
    displayName,
    accountType,
    isAdmin,
    businessName,
    vendorStatus,
    createdAt
  };
  await regenerateSession(request, {
    userId: user.id,
    storeKey,
    csrfToken: createCsrfToken()
  });
  response.json({ user: publicUser, csrfToken: request.session.csrfToken });
}));

router.post('/logout', requireCsrf, asyncRoute(async (request, response) => {
  const storeKey = request.session.storeKey;
  await regenerateSession(request, {
    storeKey,
    csrfToken: createCsrfToken()
  });
  response.set('X-CSRF-Token', request.session.csrfToken);
  response.status(204).end();
}));

export default router;
