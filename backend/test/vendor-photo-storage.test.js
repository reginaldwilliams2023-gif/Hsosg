import test from 'node:test';
import assert from 'node:assert/strict';

if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = 'postgres://velmora-test:velmora-test@localhost/velmora-test';
}
const { validateVendorPhoto } = await import('../src/vendor-photo-storage.js');

test('photo validation accepts supported image signatures', () => {
  assert.equal(validateVendorPhoto('image/jpeg', Buffer.from([0xff, 0xd8, 0xff])), 'image/jpeg');
  assert.equal(
    validateVendorPhoto('image/png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    'image/png'
  );
  assert.equal(
    validateVendorPhoto('image/webp', Buffer.from('RIFF0000WEBP', 'ascii')),
    'image/webp'
  );
});

test('photo validation rejects wrong signatures, empty files, and oversized uploads', () => {
  assert.equal(validateVendorPhoto('image/jpeg', Buffer.from('not an image')), null);
  assert.equal(validateVendorPhoto('image/png', Buffer.alloc(0)), null);
  assert.equal(
    validateVendorPhoto('image/jpeg', Buffer.alloc(10 * 1024 * 1024 + 1, 0xff)),
    null
  );
  assert.equal(validateVendorPhoto('image/gif', Buffer.from('GIF89a')), null);
});
