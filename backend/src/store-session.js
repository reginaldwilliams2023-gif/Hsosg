import { randomUUID } from 'node:crypto';

export function attachStoreKey(request, response, next) {
  if (!request.session.storeKey) {
    request.session.storeKey = randomUUID();
  }
  next();
}
