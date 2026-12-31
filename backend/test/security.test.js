import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createPasswordResetToken,
  createEmailVerificationToken,
  hashPassword,
  hashEmailVerificationToken,
  hashPasswordResetToken,
  safeEqual,
  verifyPassword
} from '../src/security.js';

test('password hashes verify without storing the original password', async () => {
  const password = 'Velmora-test-passphrase-2026';
  const hash = await hashPassword(password);

  assert.notEqual(hash, password);
  assert.match(hash, /^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/);
  assert.equal(await verifyPassword(password, hash), true);
  assert.equal(await verifyPassword('incorrect-password-value', hash), false);
});

test('invalid stored password hashes fail closed', async () => {
  assert.equal(await verifyPassword('some-password', 'not-a-password-hash'), false);
  assert.equal(await verifyPassword('some-password', 'scrypt$zz$00'), false);
});

test('safeEqual rejects mismatched values and accepts identical values', () => {
  assert.equal(safeEqual('token-value', 'token-value'), true);
  assert.equal(safeEqual('token-value', 'different'), false);
  assert.equal(safeEqual('', ''), true);
});

test('password reset tokens are random, URL-safe, and stored as hashes', () => {
  const token = createPasswordResetToken();
  const hash = hashPasswordResetToken(token);

  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.match(hash, /^[a-f0-9]{64}$/);
  assert.notEqual(hash, token);
  assert.equal(hashPasswordResetToken(token), hash);
  assert.notEqual(createPasswordResetToken(), token);
});

test('email verification tokens are random, URL-safe, and stored as hashes', () => {
  const token = createEmailVerificationToken();
  const hash = hashEmailVerificationToken(token);

  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.match(hash, /^[a-f0-9]{64}$/);
  assert.notEqual(hash, token);
  assert.equal(hashEmailVerificationToken(token), hash);
  assert.notEqual(createEmailVerificationToken(), token);
});
