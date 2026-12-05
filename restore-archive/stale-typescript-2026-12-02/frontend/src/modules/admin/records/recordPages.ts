export interface RecordPageDefinition {
  heading: string;
  subject: string;
  description: string;
  columns: readonly string[];
  filter: { label: string; options: readonly string[] };
  primaryAction?: string;
  recordActions?: readonly string[];
  previewAction?: string;
}

const status = { label: 'Status', options: ['Active', 'Inactive'] };
const viewEdit = ['View', 'Edit'];

export const recordPages = {
  subscriptions: {
    heading: 'Subscription register',
    subject: 'subscriptions',
    description: 'Review plans, vendors, and renewal dates.',
    columns: ['Subscription Name', 'Vendor', 'Product', 'Plan', 'Start Date', 'Renewal Date', 'Status', 'Actions'],
    filter: { label: 'Status', options: ['Active', 'Pending', 'Expired', 'Cancelled'] },
    primaryAction: 'Add Subscription',
    recordActions: viewEdit,
  },
  'approval-requests': {
    heading: 'Approval request queue',
    subject: 'approval requests',
    description: 'Monitor requests, their assigned BUH, and approval status.',
    columns: ['Request ID', 'Subscription', 'Submitted By', 'BUH', 'Submitted Date', 'Status', 'Actions'],
    filter: { label: 'Status', options: ['Pending', 'Approved', 'Rejected'] },
    recordActions: ['View Request'],
    previewAction: 'Remind Approver',
  },
  renewals: {
    heading: 'Renewal schedule',
    subject: 'renewals',
    description: 'Review upcoming renewals by date, vendor, and status.',
    columns: ['Subscription Name', 'Vendor', 'Renewal Date', 'Renewal Status'],
    filter: { label: 'Renewal window', options: ['Next 30 days', 'Next 60 days', 'Next 90 days'] },
  },
  allocations: {
    heading: 'License allocation register',
    subject: 'license allocations',
    description: 'Review the products and licenses assigned to employees.',
    columns: ['Employee Code', 'Employee Name', 'Work Email', 'Product', 'License Type', 'Allocation Date', 'Allocation Status', 'Actions'],
    filter: { label: 'Allocation status', options: ['Allocated', 'Revoked', 'Expired'] },
    primaryAction: 'Allocate License',
    recordActions: ['View Allocation', 'Revoke License'],
  },
  'exit-queue': {
    heading: 'License reclamation queue',
    subject: 'employee exits',
    description: 'Review assigned licenses and reclamation status for departing employees.',
    columns: ['Employee Code', 'Employee Name', 'Division', 'Exit Date', 'Assigned Licenses', 'Reclamation Status', 'Actions'],
    filter: { label: 'Reclamation status', options: ['Pending', 'In Progress', 'Complete'] },
    recordActions: ['View Exit Details', 'Review Reclamation'],
  },
  vendors: {
    heading: 'Vendor directory',
    subject: 'vendors',
    description: 'Review vendor records and points of contact.',
    columns: ['Vendor Name', 'Contact Name', 'Contact Email', 'Website', 'Status', 'Actions'],
    filter: status,
    primaryAction: 'Add Vendor',
    recordActions: viewEdit,
  },
  products: {
    heading: 'Product catalog',
    subject: 'products',
    description: 'Review products by vendor, category, and license type.',
    columns: ['Product Name', 'Vendor', 'Category', 'License Type', 'Status', 'Actions'],
    filter: status,
    primaryAction: 'Add Product',
    recordActions: viewEdit,
  },
  'product-categories': {
    heading: 'Product category catalog',
    subject: 'product categories',
    description: 'Review the categories used to organize products.',
    columns: ['Category Name', 'Description', 'Status', 'Actions'],
    filter: status,
    primaryAction: 'Add Product Category',
    recordActions: viewEdit,
  },
  'license-types': {
    heading: 'License type catalog',
    subject: 'license types',
    description: 'Review how software licenses are classified.',
    columns: ['License Type', 'Description', 'Status', 'Actions'],
    filter: status,
    primaryAction: 'Add License Type',
    recordActions: viewEdit,
  },
  buh: {
    heading: 'BUH directory',
    subject: 'BUH records',
    description: 'Review business units and their assigned BUH heads.',
    columns: ['BUH Code', 'BUH Name', 'Assigned BUH Head', 'Status', 'Actions'],
    filter: status,
    recordActions: ['View Details'],
  },
  divisions: {
    heading: 'Division directory',
    subject: 'divisions',
    description: 'Review divisions and their business unit assignments.',
    columns: ['Division Name', 'Parent BUH', 'Status', 'Actions'],
    filter: status,
    recordActions: viewEdit,
  },
  departments: {
    heading: 'Department directory',
    subject: 'departments',
    description: 'Review departments and their parent divisions.',
    columns: ['Department Name', 'Division Name', 'Status', 'Actions'],
    filter: status,
    recordActions: viewEdit,
  },
  'cost-centers': {
    heading: 'Cost center directory',
    subject: 'cost centers',
    description: 'Review cost centers and their organizational assignments.',
    columns: ['Cost Center Code', 'Cost Center Name', 'Organizational Assignment', 'Status'],
    filter: status,
  },
  employees: {
    heading: 'Employee directory',
    subject: 'employees',
    description: 'Review work contact details, division, and department.',
    columns: ['Employee Code', 'Employee Name', 'Work Email', 'Division', 'Department', 'Status'],
    filter: status,
  },
  users: {
    heading: 'Account directory',
    subject: 'user accounts',
    description: 'Review employee accounts, assigned roles, and access status.',
    columns: ['Employee Code', 'Employee Name', 'Email', 'Assigned Role', 'Account Status', 'Actions'],
    filter: { label: 'Assigned role', options: ['IT Admin', 'IT Manager', 'Business User'] },
    primaryAction: 'Add User',
    recordActions: ['View User', 'Edit Role', 'Disable Account'],
  },
  'audit-log': {
    heading: 'Audit trail',
    subject: 'audit log entries',
    description: 'Review recorded account and administrative events.',
    columns: ['Timestamp', 'Actor', 'Event', 'Resource', 'Result'],
    filter: { label: 'Event type', options: ['Authentication', 'Account', 'Configuration'] },
  },
} satisfies Record<string, RecordPageDefinition>;

export type AdminRecordPageKey = keyof typeof recordPages;
