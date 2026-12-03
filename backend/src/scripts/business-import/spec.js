'use strict';

// Single source of truth for the business-data import workbook.
// Sheets follow the AssetCentral workflow order; the importer applies them in this order.
// Column rules mirror the backend validators (catalog.service, subscription-draft.validation,
// subscription-purchase.service, license-allocation.validation, cost-allocation.validation,
// organization.validation). The API remains the final authority.

const lists = {
  status: ['active', 'inactive'],
  yesNo: ['Yes', 'No'],
  billingCycle: ['monthly', 'quarterly', 'half_yearly', 'yearly', 'two_year', 'three_year', 'other_multi_year', 'one_time'],
  scope: ['organization', 'buh', 'division', 'department', 'unassigned'],
  pricingModel: ['per_seat', 'fixed'],
  costMethod: ['dedicated', 'seat_based', 'equal', 'license_based', 'percentage', 'manual'],
};

// [Header, key, rules]. req = required. type: text | email | url | date | int | money | percent | rate | gst | list
const sheets = [
  {
    key: 'vendors', name: '1 Vendors', step: 'Vendor',
    purpose: 'Suppliers you buy software or services from. One row per vendor; one optional primary contact.',
    columns: [
      ['Vendor Name', 'vendorName', { req: true, type: 'text', max: 255, help: 'Unique. Matching ignores case and surrounding spaces.' }],
      ['Vendor Code', 'vendorCode', { type: 'text', max: 50, help: 'Optional unique code, e.g. from the finance system.' }],
      ['Vendor Category', 'vendorCategory', { type: 'text', max: 100, help: 'Free text, e.g. SaaS, Hosting, Telecom.' }],
      ['Website', 'website', { type: 'url', max: 255, help: 'http:// or https:// address.' }],
      ['Address', 'address', { type: 'text', max: 1000 }],
      ['GST Number', 'gstNumber', { type: 'gst', help: '15-character GSTIN, e.g. 33ABCDE1234F1Z5. Leave blank for foreign vendors.' }],
      ['Status', 'status', { req: true, type: 'list', list: 'status' }],
      ['Notes', 'notes', { type: 'text', max: 3000 }],
      ['Contact Name', 'contactName', { type: 'text', max: 255, help: 'Required when Contact Email is given.' }],
      ['Contact Email', 'contactEmail', { type: 'email', max: 255, help: 'Required when Contact Name is given.' }],
      ['Contact Phone', 'contactPhone', { type: 'text', max: 30 }],
    ],
  },
  {
    key: 'categories', name: '2 Categories', step: 'Product Category',
    purpose: 'Product categories, e.g. Productivity, Design, Security. "Domain Registration" is reserved by the system.',
    columns: [
      ['Category Name', 'categoryName', { req: true, type: 'text', max: 150, help: 'Unique.' }],
      ['Description', 'description', { type: 'text', max: 65535 }],
      ['Status', 'status', { req: true, type: 'list', list: 'status' }],
    ],
  },
  {
    key: 'licenseTypes', name: '3 License Types', step: 'License Type',
    purpose: 'How seats are licensed, e.g. Named User, Device, Concurrent.',
    columns: [
      ['License Type Code', 'code', { req: true, type: 'text', max: 50, help: 'Unique code, e.g. NAMED-USER. Must not start with DEMO-.' }],
      ['License Type Name', 'name', { req: true, type: 'text', max: 100, help: 'Unique display name.' }],
      ['Description', 'description', { type: 'text', max: 1000 }],
      ['Exclusive', 'isExclusive', { req: true, type: 'list', list: 'yesNo', help: 'Yes = an employee can hold only one seat of this subscription.' }],
    ],
  },
  {
    key: 'products', name: '4 Products', step: 'Product',
    purpose: 'Products sold by a vendor. Vendor, category and license type must exist (in this workbook or already in AssetCentral).',
    columns: [
      ['Product Name', 'productName', { req: true, type: 'text', max: 255, help: 'Unique per vendor.' }],
      ['Vendor Name', 'vendorName', { req: true, type: 'text', max: 255, help: 'Exactly as on sheet 1 Vendors.' }],
      ['Category Name', 'categoryName', { req: true, type: 'text', max: 150, help: 'Exactly as on sheet 2 Categories.' }],
      ['Default License Type Code', 'defaultLicenseTypeCode', { type: 'text', max: 50, help: 'Code from sheet 3 License Types.' }],
      ['Default Billing Type', 'defaultBillingType', { type: 'list', list: 'billingCycle' }],
      ['Product Website', 'productWebsite', { type: 'url', max: 255 }],
      ['Description', 'description', { type: 'text', max: 65535 }],
      ['Status', 'status', { req: true, type: 'list', list: 'status' }],
    ],
  },
  {
    key: 'costCenters', name: '5 Cost Centers', step: 'Cost Center',
    purpose: 'Optional. One cost center per department. BUH and division are derived from the department.',
    columns: [
      ['Cost Center Code', 'costCenterCode', { req: true, type: 'text', max: 50, help: 'Unique.' }],
      ['Cost Center Name', 'costCenterName', { req: true, type: 'text', max: 150 }],
      ['Department Name', 'departmentName', { req: true, type: 'text', max: 150, help: 'See the Reference sheet. Each department can have only one cost center.' }],
      ['Status', 'status', { req: true, type: 'list', list: 'status' }],
    ],
  },
  {
    key: 'subscriptions', name: '6 Subscriptions', step: 'Subscription',
    purpose: 'Contracts. Each row becomes a Draft subscription. Subscription Key links the rows on sheets 7 to 10.',
    columns: [
      ['Subscription Key', 'key', { req: true, type: 'text', max: 100, help: 'Your unique contract or reference ID. Saved as the Subscription Reference ID.' }],
      ['Subscription Name', 'subscriptionName', { req: true, type: 'text', max: 255 }],
      ['Vendor Name', 'vendorName', { req: true, type: 'text', max: 255 }],
      ['Product Name', 'productName', { req: true, type: 'text', max: 255, help: 'Product of that vendor.' }],
      ['Billing Cycle', 'billingCycle', { req: true, type: 'list', list: 'billingCycle' }],
      ['Scope', 'scopeType', { req: true, type: 'list', list: 'scope', help: 'Who owns the cost: organization, buh, division, department or unassigned.' }],
      ['Scope Name', 'scopeName', { type: 'text', max: 150, help: 'BUH code, division name or department name. Blank for organization or unassigned.' }],
      ['Cost Center Code', 'costCenterCode', { type: 'text', max: 50, help: 'Optional. Use an active, unarchived Cost Center in the selected Department.' }],
      ['Owner Employee Code', 'ownerEmployeeCode', { type: 'text', max: 40, help: 'Employee code of the business owner.' }],
      ['Responsible IT Manager Email', 'responsibleManagerEmail', { type: 'email', max: 254, help: 'Work email of an active IT Manager account.' }],
      ['External Vendor Account ID', 'externalVendorAccountId', { type: 'text', max: 255 }],
      ['Vendor Portal URL', 'vendorPortalUrl', { type: 'url', max: 2048 }],
      ['Plan Name', 'planName', { type: 'text', max: 255 }],
      ['Start Date', 'startDate', { req: true, type: 'date', help: 'Contract start (YYYY-MM-DD or an Excel date).' }],
      ['End Date', 'endDate', { type: 'date', help: 'Contract end. Must be after Start Date.' }],
      ['Billing Start Date', 'billingStartDate', { type: 'date' }],
      ['Renewal Date', 'renewalDate', { type: 'date', help: 'After Start Date and on or before End Date. Blank for one_time.' }],
      ['Auto Renewal', 'autoRenewal', { type: 'list', list: 'yesNo' }],
      ['Renewal Notice Days', 'renewalNoticeDays', { type: 'int', min: 0, maxValue: 365 }],
      ['Maximum Allowed Users', 'maximumAllowedUsers', { type: 'int', min: 1 }],
      ['Purchase Order Number', 'purchaseOrderNumber', { type: 'text', max: 100 }],
      ['Description', 'description', { type: 'text', max: 10000 }],
      ['Internal Notes', 'internalNotes', { type: 'text', max: 10000 }],
    ],
  },
  {
    key: 'purchases', name: '7 Purchases', step: 'Purchase and Activation',
    purpose: 'The verified opening purchase of each subscription. Activating it creates the license pool and the financial period.',
    columns: [
      ['Subscription Key', 'key', { req: true, type: 'text', max: 100 }],
      ['Plan Name', 'planName', { req: true, type: 'text', max: 255 }],
      ['License Type Code', 'licenseTypeCode', { type: 'text', max: 50, help: 'Required, except for Domain Registration products (leave blank and use fixed pricing with quantity 0).' }],
      ['Purchased Quantity', 'purchasedQuantity', { req: true, type: 'int', min: 0, help: 'Number of seats bought. Becomes the license pool capacity.' }],
      ['Pricing Model', 'pricingModel', { req: true, type: 'list', list: 'pricingModel' }],
      ['Unit Price', 'unitPrice', { type: 'money', help: 'Price per seat for the whole billing cycle. Only with per_seat.' }],
      ['Fixed Price', 'fixedPrice', { type: 'money', help: 'Total price for the billing cycle. Only with fixed.' }],
      ['Billing Cycle', 'billingCycle', { req: true, type: 'list', list: 'billingCycle' }],
      ['Billing Months', 'billingMonths', { type: 'int', min: 13, maxValue: 65535, help: 'Only for other_multi_year.' }],
      ['Currency', 'currency', { req: true, type: 'text', max: 3, help: 'Three-letter code, e.g. INR, USD.' }],
      ['Discount Amount', 'discountAmount', { type: 'money' }],
      ['Tax Percentage', 'taxPercentage', { type: 'percent', help: '0 to 100, e.g. 18.' }],
      ['Exchange Currency', 'exchangeCurrency', { type: 'text', max: 3, help: 'Optional reporting currency, e.g. INR for a USD purchase.' }],
      ['Exchange Rate', 'exchangeRate', { type: 'rate', help: 'Required with Exchange Currency.' }],
      ['Effective From', 'effectiveFrom', { req: true, type: 'date', help: 'Purchase start. Today or earlier, on or after the subscription Start Date.' }],
      ['Renewal Date', 'renewalDate', { type: 'date', help: 'Today or later, on or before the subscription End Date.' }],
      ['Purchase Reason', 'reason', { req: true, type: 'text', max: 255, help: 'e.g. Annual renewal per PO 4500012345.' }],
      ['Contract Verified', 'verified', { req: true, type: 'list', list: 'yesNo', help: 'Must be Yes: confirms the row was checked against the contract or invoice.' }],
    ],
  },
  {
    key: 'invoices', name: '8 Invoices', step: 'Invoice',
    purpose: 'Optional. Vendor invoices for active subscriptions.',
    columns: [
      ['Subscription Key', 'key', { req: true, type: 'text', max: 100 }],
      ['Invoice Number', 'invoiceNumber', { req: true, type: 'text', max: 100 }],
      ['Invoice Date', 'invoiceDate', { req: true, type: 'date' }],
      ['Currency', 'currency', { req: true, type: 'text', max: 3 }],
      ['Amount', 'amount', { req: true, type: 'money' }],
      ['Payment Method', 'paymentMethod', { type: 'text', max: 100 }],
      ['Payment Due Date', 'paymentDueDate', { type: 'date' }],
    ],
  },
  {
    key: 'allocations', name: '9 Allocations', step: 'Employee Allocation',
    purpose: 'Which employee holds a seat of which subscription. Seats come from the pool created by the purchase.',
    columns: [
      ['Subscription Key', 'key', { req: true, type: 'text', max: 100 }],
      ['Employee Code', 'employeeCode', { req: true, type: 'text', max: 40, help: 'Active employee code, e.g. IL010094.' }],
      ['Effective Date', 'effectiveDate', { req: true, type: 'date', help: 'Date the employee received the seat.' }],
      ['Expiry Date', 'expiryDate', { type: 'date' }],
      ['Reason', 'reason', { req: true, type: 'text', max: 400, help: 'e.g. Onboarding, Project access.' }],
      ['Notes', 'notes', { type: 'text', max: 500 }],
    ],
  },
  {
    key: 'costRules', name: '10 Cost Rules', step: 'Cost Allocation',
    purpose: 'How each subscription cost is split. Rows with the same Subscription Key and Effective From form one rule.',
    columns: [
      ['Subscription Key', 'key', { req: true, type: 'text', max: 100 }],
      ['Method', 'method', { req: true, type: 'list', list: 'costMethod', help: 'dedicated / seat_based use saved ownership or seats: leave Department blank.' }],
      ['Effective From', 'effectiveFrom', { req: true, type: 'date' }],
      ['Effective To', 'effectiveTo', { type: 'date', help: 'manual must cover exactly one calendar month.' }],
      ['Department Name', 'departmentName', { type: 'text', max: 150, help: 'For equal, license_based, percentage and manual: one row per department.' }],
      ['Percentage', 'percentage', { type: 'percent', help: 'percentage method only. Percentages of one rule must total exactly 100.' }],
      ['Manual Amount', 'amount', { type: 'money', help: 'manual method only.' }],
    ],
  },
];

module.exports = { lists, sheets };
