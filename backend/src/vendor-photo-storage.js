import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';

const imageTypes = new Map([
  ['image/jpeg', { extension: 'jpg' }],
  ['image/png', { extension: 'png' }],
  ['image/webp', { extension: 'webp' }]
]);
const mediaKeyPattern = /^[0-9a-f-]{36}\.(?:jpg|png|webp)$/i;
const maximumImageBytes = 10 * 1024 * 1024;

function hasImageSignature(contentType, buffer) {
  if (!Buffer.isBuffer(buffer)) return false;
  if (contentType === 'image/jpeg') {
    return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (contentType === 'image/png') {
    return buffer.length >= 8
      && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }
  return contentType === 'image/webp'
    && buffer.length >= 12
    && buffer.toString('ascii', 0, 4) === 'RIFF'
    && buffer.toString('ascii', 8, 12) === 'WEBP';
}

export function validateVendorPhoto(contentType, buffer) {
  return imageTypes.has(contentType)
    && Buffer.isBuffer(buffer)
    && buffer.length > 0
    && buffer.length <= maximumImageBytes
    && hasImageSignature(contentType, buffer)
    ? contentType
    : null;
}

export async function saveVendorPhoto(contentType, buffer) {
  if (config.reelStorageDriver !== 'local') {
    const error = new Error('Photo uploads are disabled until a production media provider is configured.');
    error.status = 503;
    throw error;
  }
  if (!validateVendorPhoto(contentType, buffer)) {
    const error = new Error('Upload a valid JPEG, PNG, or WebP image under 10 MB.');
    error.status = 415;
    throw error;
  }

  const key = `${randomUUID()}.${imageTypes.get(contentType).extension}`;
  const filePath = path.join(config.vendorPhotoStoragePath, key);
  await mkdir(config.vendorPhotoStoragePath, { recursive: true, mode: 0o700 });
  await writeFile(filePath, buffer, { flag: 'wx', mode: 0o600 });
  return key;
}

export async function removeVendorPhoto(key) {
  if (!mediaKeyPattern.test(key)) throw new Error('Stored vendor photo key is invalid.');
  await unlink(path.join(config.vendorPhotoStoragePath, key));
}

export function getVendorPhotoPath(key) {
  if (!mediaKeyPattern.test(key)) throw new Error('Stored vendor photo key is invalid.');
  return path.join(config.vendorPhotoStoragePath, key);
}
