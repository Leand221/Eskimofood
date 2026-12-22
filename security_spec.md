# EskimóFood Security Specification

## 1. Data Invariants
1. **Catalog Integrity**: Only verified store managers (`isAdmin()`) can create, edit prices/discounts, or delete documents in `products`, `deliveryZones`, and `settings`.
2. **PII Isolation**: Customer names, WhatsApp numbers, and street addresses live strictly in `orders/{orderId}`. Unauthenticated guests can `create` an order in `pending` state, and can NEVER `get`, `list`, `update`, or `delete` `orders`.
3. **Public Live Tracking**: Non-PII status tracking lives in `orderTracking/{orderId}`. Guests can only `get` a specific document if they know its unguessable `orderId`, never `list` the collection. Creating an `orderTracking` document requires an atomic `existsAfter` matching document in `orders/{orderId}`.
4. **Server Time Enforcement**: All `createdAt` and `updatedAt` fields must equal `request.time`; `createdAt` is immutable on updates.
5. **State Machine Integrity**: Newly created orders must have `status == 'pending'` and `whatsappSent == false`. Only managers can advance `status` or mark `whatsappSent == true`.

## 2. The "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. Guest attempts to `list` `/orders` to scrape customer WhatsApp numbers and addresses.
2. Guest attempts to `get` `/orders/{orderId}` belonging to another customer.
3. Guest attempts to `list` `/orderTracking` to enumerate active orders.
4. Guest creates an order with `status: "accepted"` and `whatsappSent: true` to spoof confirmation.
5. Guest creates an order with a ghost field `isAdmin: true` (Shadow Field attack).
6. Guest creates an order with `total: -50` or `subtotal: -10`.
7. Guest creates an order with a 200KB string in `customerName` (Resource Poisoning).
8. Guest attempts to `create` `/orderTracking/{orderId}` without atomically creating `/orders/{orderId}`.
9. Non-admin signed-in user attempts to `update` a product price in `/products/{productId}`.
10. Unverified email user attempts to access `/admins/{uid}` even with matching email string.
11. Non-admin signed-in user attempts to add themselves to `/admins/{uid}` (Privilege Escalation).
12. Guest attempts to `update` `/orderTracking/{orderId}` status directly to `"delivered"`.
