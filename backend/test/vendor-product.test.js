import test from 'node:test';
import assert from 'node:assert/strict';
import { parseVendorProduct } from '../src/vendor-product.js';

const validProduct = {
  name: 'Studio Speaker',
  category: 'Electronics',
  description: 'A compact speaker designed for clear everyday listening.',
  price: '10000.50',
  originalPrice: '12000.00',
  stockQuantity: 4,
  rating: 4.8,
  accent: '#00e5a8'
};

test('vendor product input is normalized without trusting client ownership or badges', () => {
  const product = parseVendorProduct({
    ...validProduct,
    name: '  Studio Speaker  ',
    vendorId: 'another-vendor',
    badge: 'Best Seller'
  });

  assert.equal(product.name, 'Studio Speaker');
  assert.equal(product.vendorId, undefined);
  assert.equal(product.badge, 'Vendor listing');
  assert.equal(product.price, '10000.50');
});

test('vendor product validation rejects malformed values and invalid price ordering', () => {
  assert.equal(parseVendorProduct(null), null);
  assert.equal(parseVendorProduct({ ...validProduct, stockQuantity: -1 }), null);
  assert.equal(parseVendorProduct({ ...validProduct, price: '1e6' }), null);
  assert.equal(parseVendorProduct({ ...validProduct, originalPrice: '9999.99' }), null);
  assert.equal(parseVendorProduct({ ...validProduct, accent: 'rgb(0, 0, 0)' }), null);
  assert.equal(parseVendorProduct({ ...validProduct, description: 'Short' }), null);
});
