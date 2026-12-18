'use strict';

const { AuthError } = require('../auth/auth.service.js');
const { readPortfolioFilters } = require('../dashboard/portfolio-filters.js');
const { DOMAIN_CATEGORY_NAME, createCatalogRepository } = require('./catalog.repository.js');
const { vendorBillingCycles, vendorBillingCurrencies } = require('./vendor-billing.js');

const conflicts = {
  VENDOR_DUPLICATE: 'A vendor with that name or code already exists.',
  VENDOR_CONTACT_DUPLICATE: 'This vendor already has a contact with that email address.',
  VENDOR_CONTACT_MISMATCH: 'The selected contact is not linked to this vendor. Refresh the vendor and try again.',
  PRODUCT_CATEGORY_DUPLICATE: 'A product category with that name already exists.',
  DOMAIN_CATEGORY_PROTECTED: 'Domain Registration is protected because it separates domains from subscriptions.',
  INACTIVE_PRODUCT_CATEGORY: 'Choose an active category for a new product assignment.',
  VENDOR_CODE_IMMUTABLE: 'Vendor code is fixed after creation.',
  INACTIVE_PRODUCT_VENDOR: 'Choose an active vendor for the product.',
  INACTIVE_PRODUCT_LICENSE_TYPE: 'Choose an active license type for the default.',
  PRODUCT_VENDOR_LINKED: 'A product linked to subscriptions must keep its current vendor.',
  PRODUCT_DUPLICATE: 'This vendor already has a product with that name.',
};

const missing = {
  PRODUCT_CATEGORY_NOT_FOUND: 'The product category could not be found.',
  PRODUCT_LICENSE_TYPE_NOT_FOUND: 'The selected license type could not be found.',
  PRODUCT_VENDOR_NOT_FOUND: 'The selected vendor could not be found.',
  PRODUCT_NOT_FOUND: 'The product could not be found.',
};

async function runCatalog(operation, duplicateCode = 'VENDOR_DUPLICATE') {
  try {
    return await operation();
  } catch (error) {
    if (error.code === 'ER_NO_SUCH_TABLE' || error.code === 'ER_BAD_FIELD_ERROR') {
      throw new AuthError(503, 'CATALOG_SCHEMA_UNAVAILABLE', 'The catalog tables or links are unavailable.');
    }
    const code = error.code === 'ER_DUP_ENTRY' ? duplicateCode : error.code;
    if (code === 'VENDOR_STATUS_REASON_REQUIRED') throw invalid('Enter a reason for the vendor status change.');
    if (Object.hasOwn(conflicts, code)) throw new AuthError(409, code, conflicts[code]);
    if (Object.hasOwn(missing, code)) throw new AuthError(404, code, missing[code]);
    throw error;
  }
}

function invalid(message) {
  return new AuthError(400, 'INVALID_VENDOR', message);
}

function entityId(value, code, label) {
  if (!['string', 'number'].includes(typeof value) || !/^[1-9][0-9]*$/.test(value) || Number(value) > 4294967295) {
    throw new AuthError(400, code, 'Select a valid ' + label + ' ID.');
  }
  return Number(value);
}

const vendorId = value => entityId(value, 'INVALID_VENDOR_ID', 'vendor');
const productId = value => entityId(value, 'INVALID_PRODUCT_ID', 'product');
const categoryId = value => entityId(value, 'INVALID_PRODUCT_CATEGORY_ID', 'product category');
const invalidCategory = message => new AuthError(400, 'INVALID_PRODUCT_CATEGORY', message);
const invalidProduct = message => new AuthError(400, 'INVALID_PRODUCT', message);

function text(value, label, max, required = false, invalidInput = invalid) {
  if (value != null && typeof value !== 'string') throw invalidInput(label + ' must be text.');
  const trimmed = value?.trim() || null;
  if (required && trimmed === null) throw invalidInput(label + ' is required.');
  if (trimmed?.length > max) throw invalidInput(label + ' must be at most ' + max + ' characters.');
  return trimmed;
}

function fields(body, allowed, invalidInput = invalid, subject = 'vendor') {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalidInput('Send ' + subject + ' details as a JSON object.');
  if (Object.keys(body).some(key => !allowed.includes(key))) throw invalidInput('The request contains unsupported ' + subject + ' fields.');
}

function website(value, invalidInput = invalid) {
  const url = text(value, 'Website', 255, false, invalidInput);
  if (url === null) return url;
  const parsed = URL.canParse(url) ? new URL(url) : null;
  if (!/^https?:\/\//i.test(url) || !parsed?.hostname || parsed.username || parsed.password) {
    throw invalidInput('Website must be an HTTP or HTTPS address.');
  }
  return url;
}

function contactDetails(body, updating) {
  fields(body, updating ? ['id', 'contactName', 'contactEmail', 'contactPhone']
    : ['contactName', 'contactEmail', 'contactPhone']);
  const contactName = text(body.contactName, 'Contact name', 255, true);
  const contactEmail = text(body.contactEmail, 'Contact email', 255, true);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) throw invalid('Enter a valid contact email address.');
  const contact = {
    contact_name: contactName,
    contact_email: contactEmail,
  };
  if (Object.hasOwn(body, 'contactPhone')) contact.contact_phone = text(body.contactPhone, 'Contact number', 30);
  if (Object.hasOwn(body, 'id')) {
    if (!['string','number'].includes(typeof body.id) || !/^[1-9][0-9]*$/.test(body.id) || Number(body.id) > 4294967295) {
      throw invalid('Select a valid contact ID.');
    }
    contact.id = Number(body.id);
  }
  return contact;
}

function gstNumber(value) {
  const number = text(value, 'GST number', 15)?.toUpperCase() ?? null;
  if (number !== null && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/.test(number)) {
    throw invalid('Enter a valid 15-character GST number.');
  }
  return number;
}

function readBillingDetails(value) {
  if (value === null) return null;
  fields(value, ['billingCycle', 'currency', 'amount'], invalid, 'billing');
  const { billingCycle, currency, amount } = value;
  if (typeof billingCycle !== 'string' || !Object.hasOwn(vendorBillingCycles, billingCycle)) {
    throw invalid('Choose a billing cycle.');
  }
  if (!vendorBillingCurrencies.has(currency)) throw invalid('Choose a billing currency.');
  if (typeof amount !== 'string' || !/^\d{1,12}(?:\.\d{1,2})?$/u.test(amount)) {
    throw invalid('Enter a billing amount with up to 12 whole digits and 2 decimal places.');
  }
  return { billingCycle, currency, amount };
}

function vendorDetails(body, updating = false) {
  const allowed = ['vendorName', 'vendorCode', 'vendorCategory', 'website', 'address', 'gstNumber', 'notes', 'status', 'contact', 'billingDetails'];
  if (updating) allowed.push('reason');
  fields(body, allowed);
  const vendor = {};
  if (!updating || Object.hasOwn(body, 'vendorName')) vendor.vendor_name = text(body.vendorName, 'Vendor name', 255, true);
  if (Object.hasOwn(body, 'vendorCode')) vendor.vendor_code = text(body.vendorCode, 'Vendor code', 50);
  if (Object.hasOwn(body, 'vendorCategory')) vendor.vendor_category = text(body.vendorCategory, 'Vendor category', 100);
  if (Object.hasOwn(body, 'website')) vendor.website = website(body.website);
  if (Object.hasOwn(body, 'address')) vendor.address = text(body.address, 'Address', 1000);
  if (Object.hasOwn(body, 'gstNumber')) vendor.gst_number = gstNumber(body.gstNumber);
  if (Object.hasOwn(body, 'notes')) vendor.notes = text(body.notes, 'Notes', 3000);
  if (Object.hasOwn(body, 'status')) vendor.status = statusValue(body.status, invalid);
  const reason = Object.hasOwn(body, 'reason') ? text(body.reason, 'Status change reason', 255, true) : undefined;
  if (reason !== undefined && vendor.status === undefined) throw invalid('Choose a status for the change reason.');
  const contact = Object.hasOwn(body, 'contact') ? contactDetails(body.contact, updating) : undefined;
  const billingDetails = Object.hasOwn(body, 'billingDetails') ? readBillingDetails(body.billingDetails) : undefined;
  if (!Object.keys(vendor).length && !contact && billingDetails === undefined) throw invalid('Enter vendor details to save.');
  return { vendor, contact, ...(reason !== undefined && { reason }), ...(billingDetails !== undefined && { billingDetails }) };
}

function statusValue(value, invalidInput) {
  if (!['active', 'inactive'].includes(value)) throw invalidInput('Choose Active or Inactive.');
  return value;
}

function description(value, invalidInput) {
  const result = text(value, 'Description', 65535, false, invalidInput);
  if (result && Buffer.byteLength(result, 'utf8') > 65535) throw invalidInput('Description is too long.');
  return result;
}

function categoryFilters({ status, search } = {}) {
  const filter = {};
  if (status !== undefined) filter.status = statusValue(status, invalidCategory);
  if (search !== undefined) {
    const term = text(search, 'Search term', 150, false, invalidCategory);
    if (term) filter.search = term;
  }
  return filter;
}

function categoryDetails(body, updating = false) {
  const allowed = ['categoryName', 'description'];
  if (!updating) allowed.push('status');
  fields(body, allowed, invalidCategory, 'product category');
  const values = {};
  if (!updating || Object.hasOwn(body, 'categoryName')) {
    const name = text(body.categoryName, 'Category name', Infinity, true, invalidCategory).replace(/\s+/gu, ' ');
    if (name.length > 150) throw invalidCategory('Category name must be at most 150 characters.');
    if (!updating && name.toLowerCase() === DOMAIN_CATEGORY_NAME.toLowerCase()) {
      throw new AuthError(409, 'DOMAIN_CATEGORY_PROTECTED', conflicts.DOMAIN_CATEGORY_PROTECTED);
    }
    values.category_name = name;
  }
  if (Object.hasOwn(body, 'description') || !updating) values.description = description(body.description, invalidCategory);
  if (!updating) values.status = statusValue(body.status === undefined ? 'active' : body.status, invalidCategory);
  if (!Object.keys(values).length) throw invalidCategory('Enter category details to save.');
  return values;
}

function productDetails(body, updating = false) {
  fields(body, ['productName', 'vendorId', 'categoryId', 'description', 'productWebsite', 'defaultBillingType', 'defaultLicenseTypeId', 'status'],
    invalidProduct, 'product');
  const values = {};
  if (!updating || Object.hasOwn(body, 'productName')) {
    values.product_name = text(body.productName, 'Product name', 255, true, invalidProduct);
  }
  if (!updating || Object.hasOwn(body, 'vendorId')) values.vendor_id = vendorId(body.vendorId);
  if (!updating || Object.hasOwn(body, 'categoryId')) {
    const category = body.categoryId;
    values.category_id = category == null || (typeof category === 'string' && !category.trim()) ? null : categoryId(category);
  }
  if (Object.hasOwn(body, 'description')) values.description = description(body.description, invalidProduct);
  if (Object.hasOwn(body, 'productWebsite')) values.product_website = website(body.productWebsite, invalidProduct);
  if (Object.hasOwn(body, 'defaultBillingType')) {
    values.default_billing_type = text(body.defaultBillingType, 'Billing type', 30, false, invalidProduct);
  }
  if (Object.hasOwn(body, 'defaultLicenseTypeId')) {
    values.default_license_type_id = body.defaultLicenseTypeId === null ? null
      : entityId(body.defaultLicenseTypeId, 'INVALID_PRODUCT_LICENSE_TYPE_ID', 'license type');
  }
  if (Object.hasOwn(body, 'status')) values.status = statusValue(body.status, invalidProduct);
  if (!Object.keys(values).length) throw invalidProduct('Enter product details to save.');
  return values;
}

function requireItem(item, code) {
  if (!item) throw new AuthError(404, code, missing[code]);
  return item;
}

function requireVendor(item) {
  if (!item) throw new AuthError(404, 'VENDOR_NOT_FOUND', 'The vendor could not be found.');
  return item;
}

function createCatalogService(repository = createCatalogRepository()) {
  return {
    listVendors(query = {}) {
      const filters = readPortfolioFilters(query, 'subscriptionStatus');
      const status = query.status;
      if (status !== undefined && !['active', 'inactive'].includes(status)) throw invalid('Choose Active or Inactive.');
      return runCatalog(() => repository.listVendors(filters, status));
    },
    vendorChoices(query) {
      const { choices, q = '', page = '1' } = query;
      if (choices !== 'active' || Object.keys(query).some(key => !['choices', 'q', 'page'].includes(key)) ||
          typeof q !== 'string' || [...q].length > 100 || /[\u0000-\u001f\u007f]/u.test(q) ||
          typeof page !== 'string' || !/^[1-9]\d{0,4}$/u.test(page) || Number(page) > 10000) {
        throw invalid('Select a valid vendor choice page.');
      }
      return runCatalog(() => repository.vendorChoices(q.trim(), Number(page)));
    },
    getVendor: value => runCatalog(async () => requireVendor(await repository.getVendor(vendorId(value)))),
    createVendor: (body, audit) => runCatalog(() => repository.createVendor(vendorDetails(body), audit)),
    updateVendor: (value, body, audit) => runCatalog(async () =>
      requireVendor(await repository.updateVendor(vendorId(value), vendorDetails(body, true), audit))),
    updateVendorStatus: (value, body, audit) => runCatalog(async () => {
      fields(body, ['status', 'reason']);
      const id = vendorId(value);
      const status = statusValue(body.status, invalid);
      const reason = text(body.reason, 'Status change reason', 255, true);
      return requireVendor(await repository.updateVendor(id, { vendor: { status }, reason }, audit));
    }),
    listProductLicenseTypes: () => runCatalog(() => repository.listProductLicenseTypes()),
    listProducts: value => runCatalog(() => repository.listProducts(value === undefined ? undefined : vendorId(value))),
    getProduct: value => runCatalog(async () =>
      requireItem(await repository.getProduct(productId(value)), 'PRODUCT_NOT_FOUND')),
    createProduct: (body, audit) => runCatalog(() => repository.createProduct(productDetails(body), audit), 'PRODUCT_DUPLICATE'),
    updateProduct: (value, body, audit) => runCatalog(async () =>
      requireItem(await repository.updateProduct(productId(value), productDetails(body, true), audit), 'PRODUCT_NOT_FOUND'),
    'PRODUCT_DUPLICATE'),
    listProductCategories: query => runCatalog(() => repository.listProductCategories(categoryFilters(query))),
    getProductCategory: value => runCatalog(async () =>
      requireItem(await repository.getProductCategory(categoryId(value)), 'PRODUCT_CATEGORY_NOT_FOUND')),
    createProductCategory: (body, audit) => runCatalog(() =>
      repository.createProductCategory(categoryDetails(body), audit), 'PRODUCT_CATEGORY_DUPLICATE'),
    updateProductCategory: (value, body, audit) => runCatalog(async () =>
      requireItem(await repository.updateProductCategory(categoryId(value), categoryDetails(body, true), audit), 'PRODUCT_CATEGORY_NOT_FOUND'),
    'PRODUCT_CATEGORY_DUPLICATE'),
    updateProductCategoryStatus: (value, body, audit) => runCatalog(async () => {
      fields(body, ['status'], invalidCategory, 'product category');
      const status = statusValue(body.status, invalidCategory);
      return requireItem(await repository.updateProductCategoryStatus(categoryId(value), status, audit), 'PRODUCT_CATEGORY_NOT_FOUND');
    }),
  };
}

module.exports = { createCatalogService };

