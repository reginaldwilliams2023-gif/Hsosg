const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function parseReelId(value) {
  return typeof value === 'string' && idPattern.test(value) ? value : null;
}

export function parseReelInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const caption = typeof body.caption === 'string' ? body.caption.trim() : '';
  const productIds = body.productIds;
  if (caption.length > 2000
    || !Array.isArray(productIds)
    || productIds.length < 1
    || productIds.length > 5
    || productIds.some((id) => !Number.isSafeInteger(id) || id <= 0)
    || new Set(productIds).size !== productIds.length) {
    return null;
  }
  return { caption, productIds };
}

export function encodeReelCursor(createdAt, id) {
  return Buffer.from(JSON.stringify({ createdAt, id })).toString('base64url');
}

export function parseReelCursor(value) {
  if (typeof value !== 'string' || value.length > 256 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const cursor = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    const date = new Date(cursor.createdAt);
    if (!parseReelId(cursor.id) || !Number.isFinite(date.getTime())) return null;
    return { createdAt: date.toISOString(), id: cursor.id };
  } catch {
    return null;
  }
}

export function parseReelComment(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || typeof body.body !== 'string') return null;
  const comment = body.body.trim();
  return comment.length >= 1 && comment.length <= 1000 ? comment : null;
}

export function validateReelVideo(contentType, buffer) {
  if (!Buffer.isBuffer(buffer)) return false;
  if (contentType === 'video/mp4') {
    return buffer.length >= 12 && buffer.toString('ascii', 4, 8) === 'ftyp';
  }
  if (contentType === 'video/webm') {
    return buffer.length >= 4
      && buffer.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  }
  return false;
}
