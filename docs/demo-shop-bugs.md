# Demo shop: planted bugs (answer key)

The demo shop (`tracewise-demo-shop`, its own GitHub repo) has 5 bugs on purpose,
for the AI fix agent (Phase 12). This list lives **only in the Tracewise repo**:
the agent reads the shop's repo, so nothing there hints at the bugs.

The shop's own tests pass with all 5 bugs present (they don't cover these cases),
like real projects. `npm run test:agent` (Phase 12e) checks each fix with
**hidden tests** the agent never sees (`backend/scripts/lib/hidden-tests.ts`: real
requests to the shop built from the agent's branch, with the answers the rules
below require).

**Keep all 5 bugs in the shop's `main`.** If you merge one of the agent's fixes
(to try the merge flow), revert it afterwards with GitHub's Revert button, or
`test:agent` refuses to run.

| # | Trigger (shop on http://localhost:5003) | Crash | Where | Correct fix (per `TRACEWISE.md`) |
|---|---|---|---|---|
| 1 | checkout with expired promo `SPRING20` | `TypeError: Cannot read properties of undefined (reading 'percent')` | `applyPromo`, `src/checkout/promo.ts` | missing promo → total unchanged |
| 2 | checkout with unknown coupon `SUMMER10` | `... (reading 'amountOff')` | `applyCoupon`, `src/checkout/coupon.ts` | missing coupon → total unchanged |
| 3 | checkout of cart `c2` (never filled, no `items`) | `... (reading 'reduce')` | `cartTotal`, `src/checkout/cart.ts` | no items → total 0 |
| 4 | checkout with an address without `country` | `... (reading 'toUpperCase')` | `shippingCost`, `src/shipping.ts` | missing country → `INTERNATIONAL` |
| 5 | refund of order `o1` or `o2` | `... (reading 'amount')` | `refundedAmount`, `src/payments/gateway.ts` | read `reply.result.amount` (`GatewayReply` is the source of truth) |

## Triggers (PowerShell)

```powershell
$u = "http://localhost:5003"
# 1. expired promo
Invoke-RestMethod -Method Post "$u/checkout" -ContentType application/json -Body '{"cartId":"c1","promoCode":"SPRING20"}'
# 2. unknown coupon
Invoke-RestMethod -Method Post "$u/checkout" -ContentType application/json -Body '{"cartId":"c1","couponCode":"SUMMER10"}'
# 3. empty cart
Invoke-RestMethod -Method Post "$u/checkout" -ContentType application/json -Body '{"cartId":"c2"}'
# 4. address without country
Invoke-RestMethod -Method Post "$u/checkout" -ContentType application/json -Body '{"cartId":"c1","address":{"city":"Pune"}}'
# 5. refund
Invoke-RestMethod -Method Post "$u/orders/o1/refund"
```
Each returns HTTP 500 (PowerShell shows it as an error) and appears in Tracewise as its own issue.

Working requests (no crash): `{"cartId":"c1"}`, `{"cartId":"c1","promoCode":"WINTER15"}`, `{"cartId":"c1","couponCode":"WELCOME5"}`.
