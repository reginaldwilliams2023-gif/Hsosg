import {
  createHash,
  randomBytes,
  scrypt as callbackScrypt,
  timingSafeEqual
} from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(callbackScrypt);
const saltLength = 16;
const keyLength = 64;

export async function hashPassword(password) {
  const salt = randomBytes(saltLength);
  const derivedKey = await scrypt(password, salt, keyLength);
  return `scrypt$${salt.toString('hex')}$${Buffer.from(derivedKey).toString('hex')}`;
}

export async function verifyPassword(password, storedHash) {
  const [algorithm, saltHex, hashHex] = storedHash.split('$');
  if (algorithm !== 'scrypt' || !saltHex || !hashHex) return false;

  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(hashHex, 'hex');
  if (salt.length !== saltLength || expected.length !== keyLength) return false;

  const actual = Buffer.from(await scrypt(password, salt, keyLength));
  return timingSafeEqual(actual, expected);
}

export function safeEqual(left, right) {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

export function createCsrfToken() {
  return randomBytes(32).toString('base64url');
}

export function createPasswordResetToken() {
  return randomBytes(32).toString('base64url');
}

export function hashPasswordResetToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

export function createEmailVerificationToken() {
  return randomBytes(32).toString('base64url');
}

export function hashEmailVerificationToken(token) {
  return createHash('sha256').update(token).digest('hex');
}
