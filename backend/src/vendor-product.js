function validText(value, minimum, maximum) {
  return typeof value === 'string' && value.trim().length >= minimum && value.trim().length <= maximum;
}

function toMinorUnits(value) {
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
}

export function parseVendorProduct(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const category = typeof body.category === 'string' ? body.category.trim() : '';
  const description = typeof body.description === 'string' ? body.description.trim() : '';
  const price = typeof body.price === 'string' || typeof body.price === 'number'
    ? String(body.price)
    : '';
  const originalPrice = typeof body.originalPrice === 'string' || typeof body.originalPrice === 'number'
    ? String(body.originalPrice)
    : '';
  const stockQuantity = body.stockQuantity;
  const rating = body.rating;
  const accent = typeof body.accent === 'string' ? body.accent : '';

  if (!validText(name, 2, 160)
    || !validText(category, 2, 50)
    || !validText(description, 10, 2000)
    || !/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(price)
    || !/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(originalPrice)
    || !Number.isSafeInteger(stockQuantity)
    || stockQuantity < 0
    || stockQuantity > 100000
    || typeof rating !== 'number'
    || !Number.isFinite(rating)
    || !Number.isInteger(rating * 10)
    || rating < 0
    || rating > 5
    || !/^#[0-9a-fA-F]{6}$/.test(accent)) {
    return null;
  }

  if (toMinorUnits(originalPrice) < toMinorUnits(price)) return null;
  return {
    name,
    category,
    description,
    price,
    originalPrice,
    stockQuantity,
    rating,
    accent,
    badge: 'Vendor listing'
  };
}
