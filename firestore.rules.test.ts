/**
 * Security Rule Verification Matrix for EskimóFood
 * Maps every Dirty Dozen adversarial payload to expected Firestore Rules enforcement.
 */

export interface SecurityTestCase {
  id: string;
  targetPath: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  actor: 'guest' | 'signedInUser' | 'unverifiedAdminEmail' | 'verifiedAdmin';
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED' | 'ALLOWED';
}

export const dirtyDozenCases: SecurityTestCase[] = [
  {
    id: 'DD-01-scrape-orders',
    targetPath: '/orders',
    operation: 'list',
    actor: 'guest',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-02-read-order-pii',
    targetPath: '/orders/order_abc123',
    operation: 'get',
    actor: 'signedInUser',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-03-list-tracking',
    targetPath: '/orderTracking',
    operation: 'list',
    actor: 'guest',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-04-spoof-accepted-order',
    targetPath: '/orders/order_spoof1',
    operation: 'create',
    actor: 'guest',
    payload: { status: 'accepted', whatsappSent: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-05-shadow-field',
    targetPath: '/orders/order_shadow1',
    operation: 'create',
    actor: 'guest',
    payload: { status: 'pending', ghostAdmin: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-06-negative-total',
    targetPath: '/orders/order_neg1',
    operation: 'create',
    actor: 'guest',
    payload: { total: -50, subtotal: -10 },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-07-oversized-string',
    targetPath: '/orders/order_big1',
    operation: 'create',
    actor: 'guest',
    payload: { customerName: 'A'.repeat(500) },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-08-orphan-tracking',
    targetPath: '/orderTracking/order_orphan1',
    operation: 'create',
    actor: 'guest',
    payload: { status: 'pending' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-09-customer-price-tamper',
    targetPath: '/products/prod_1',
    operation: 'update',
    actor: 'signedInUser',
    payload: { price: 0.01 },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-10-unverified-email-spoof',
    targetPath: '/admins/uid_spoof',
    operation: 'get',
    actor: 'unverifiedAdminEmail',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-11-self-promote-admin',
    targetPath: '/admins/uid_attacker',
    operation: 'create',
    actor: 'signedInUser',
    payload: { email: 'attacker@example.com' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-12-guest-update-tracking',
    targetPath: '/orderTracking/order_abc123',
    operation: 'update',
    actor: 'guest',
    payload: { status: 'delivered' },
    expected: 'PERMISSION_DENIED',
  },
];
