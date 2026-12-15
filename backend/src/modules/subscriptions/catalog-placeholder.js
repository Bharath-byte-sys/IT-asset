'use strict';

const { AuthError } = require('../auth/auth.service.js');

// Vendor and product are optional when adding a subscription or domain. The database still links every
// record to a product, so a left-out vendor or product is saved under a "Not specified" placeholder,
// which can be replaced with the real vendor and product later.
const PLACEHOLDER_VENDOR_CODE = 'NOT-SPECIFIED';
const PLACEHOLDER_VENDOR_NAME = 'Not specified';
const PLACEHOLDER_PRODUCTS = Object.freeze({
  domain: { name: 'Not specified (domain)', category: 'Domain Registration' },
  subscription: { name: 'Not specified', category: 'Software Subscriptions' },
});
const placeholderProductNames = Object.freeze(Object.values(PLACEHOLDER_PRODUCTS).map(product => product.name));

async function placeholderVendorId(db) {
  const saved = await db('vendors').where('vendor_code', PLACEHOLDER_VENDOR_CODE).first('id');
  if (saved) return saved.id;
  const [id] = await db('vendors').insert({ vendor_code: PLACEHOLDER_VENDOR_CODE, vendor_name: PLACEHOLDER_VENDOR_NAME,
    status: 'active', notes: 'System record for subscriptions and domains saved without a vendor.' });
  return id;
}

async function placeholderProductId(db, vendorId, domain) {
  const { name, category } = PLACEHOLDER_PRODUCTS[domain ? 'domain' : 'subscription'];
  const saved = await db('products').where('vendor_id', vendorId).whereRaw('TRIM(product_name) = ?', [name]).first('id');
  if (saved) return saved.id;
  const categoryRow = await db('product_categories').where('category_name', category).first('id');
  if (!categoryRow) {
    throw new AuthError(409, 'PLACEHOLDER_CATEGORY_UNAVAILABLE', 'The ' + category + ' category is needed to save without a product.');
  }
  const [id] = await db('products').insert({ vendor_id: vendorId, category_id: categoryRow.id, product_name: name,
    status: 'active', description: 'System record for entries saved without a product.' });
  return id;
}

// Fill a left-out product (and vendor) with the placeholder. A chosen vendor is kept.
async function withPlaceholderCatalog(db, draft, { domainOnly = false } = {}) {
  if (draft.productId != null) return draft;
  const vendorId = draft.vendorId ?? await placeholderVendorId(db);
  return { ...draft, vendorId, productId: await placeholderProductId(db, vendorId, domainOnly) };
}

// Keep placeholders out of the Vendor and Product choices; they are chosen by leaving the field empty.
function hidePlaceholderVendors(query, alias = 'v') {
  return query.whereRaw('NOT (?? <=> ?)', [alias + '.vendor_code', PLACEHOLDER_VENDOR_CODE]);
}

function hidePlaceholderProducts(query, alias = 'p') {
  return query.whereNotIn(alias + '.product_name', placeholderProductNames);
}

function catalogFlags({ vendorName, productName }) {
  return {
    vendorUnspecified: vendorName === PLACEHOLDER_VENDOR_NAME,
    productUnspecified: placeholderProductNames.includes(productName),
  };
}

module.exports = {
  PLACEHOLDER_VENDOR_CODE, catalogFlags, hidePlaceholderProducts, hidePlaceholderVendors, placeholderVendorId,
  withPlaceholderCatalog,
};
