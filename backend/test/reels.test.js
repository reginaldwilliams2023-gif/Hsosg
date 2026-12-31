import test from 'node:test';
import assert from 'node:assert/strict';
import {
  encodeReelCursor,
  parseReelComment,
  parseReelCursor,
  parseReelId,
  parseReelInput,
  validateReelVideo
} from '../src/reels.js';

const reelId = '127c9c60-9246-4d2c-9b43-671aa0ce71d0';

test('Reel metadata accepts a caption and distinct positive product IDs only', () => {
  assert.deepEqual(parseReelInput({
    caption: '  New collection  ',
    productIds: [2, 8]
  }), { caption: 'New collection', productIds: [2, 8] });
  assert.equal(parseReelInput({ caption: '', productIds: [2, 2] }), null);
  assert.equal(parseReelInput({ caption: 'x'.repeat(2001), productIds: [2] }), null);
  assert.equal(parseReelInput({ caption: '', productIds: [0] }), null);
});

test('Reel IDs and comments are validated', () => {
  assert.equal(parseReelId(reelId), reelId);
  assert.equal(parseReelId('../media'), null);
  assert.equal(parseReelComment({ body: '  Nice styling!  ' }), 'Nice styling!');
  assert.equal(parseReelComment({ body: ' ' }), null);
  assert.equal(parseReelComment({ body: 'x'.repeat(1001) }), null);
});

test('feed cursors encode stable timestamps and reject malformed input', () => {
  const createdAt = '2025-01-02T03:04:05.000Z';
  const cursor = parseReelCursor(encodeReelCursor(createdAt, reelId));
  assert.deepEqual(cursor, { createdAt, id: reelId });
  assert.equal(parseReelCursor('not-a-cursor'), null);
});

test('video upload signatures must match the declared supported media type', () => {
  const mp4 = Buffer.alloc(12);
  mp4.write('ftyp', 4, 'ascii');
  const webm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x00]);
  assert.equal(validateReelVideo('video/mp4', mp4), true);
  assert.equal(validateReelVideo('video/webm', webm), true);
  assert.equal(validateReelVideo('video/mp4', webm), false);
  assert.equal(validateReelVideo('video/quicktime', mp4), false);
});
