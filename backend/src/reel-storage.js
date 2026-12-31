import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { validateReelVideo as isValidReelVideo } from './reels.js';

const videoTypes = new Map([
  ['video/mp4', { extension: 'mp4' }],
  ['video/webm', { extension: 'webm' }]
]);
const mediaKeyPattern = /^[0-9a-f-]{36}\.(?:mp4|webm)$/i;

export function validateReelVideo(contentType, buffer) {
  return videoTypes.has(contentType) && isValidReelVideo(contentType, buffer) ? contentType : null;
}

export async function saveReelVideo(contentType, buffer) {
  if (config.reelStorageDriver !== 'local') {
    const error = new Error('Video uploads are disabled until a production media provider is configured.');
    error.status = 503;
    throw error;
  }
  if (!validateReelVideo(contentType, buffer)) {
    const error = new Error('Upload a valid MP4 or WebM video.');
    error.status = 415;
    throw error;
  }

  const extension = videoTypes.get(contentType).extension;
  const key = `${randomUUID()}.${extension}`;
  const filePath = path.join(config.reelStoragePath, key);
  await mkdir(config.reelStoragePath, { recursive: true, mode: 0o700 });
  await writeFile(filePath, buffer, { flag: 'wx', mode: 0o600 });
  return key;
}

export async function removeReelVideo(key) {
  if (!mediaKeyPattern.test(key)) {
    throw new Error('Stored Reel media key is invalid.');
  }
  await unlink(path.join(config.reelStoragePath, key));
}

export function getReelVideoPath(key) {
  if (!mediaKeyPattern.test(key)) {
    throw new Error('Stored Reel media key is invalid.');
  }
  return path.join(config.reelStoragePath, key);
}
