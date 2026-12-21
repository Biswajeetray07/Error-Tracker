// Hidden tests for `npm run test:agent` (Phase 12e).
//
// They live ONLY in the Tracewise repo. The fix agent reads the demo shop's
// repo (through GitHub) and never sees this file, so a fix that only fools the
// shop's visible tests, or the test the agent wrote itself, does not count.
//
// Each check is a real HTTP request to the shop built from the agent's branch,
// with the answer the shop's rules (its TRACEWISE.md) require: not just "no
// crash" but the right price. The planted bugs are listed in docs/demo-shop-bugs.md.

export interface ShopRequest {
  method: "POST";
  path: string;
  body?: unknown;
}

export interface HiddenCheck {
  name: string;
  request: ShopRequest;
  status: number;
  /** The whole JSON answer (compared exactly: the response shape must not change). Omitted: status only. */
  body?: unknown;
}

export interface PlantedBug {
  id: number;
  name: string;
  /** The request that crashes the shop while the bug is there */
  trigger: ShopRequest;
  /** The crash message, to find its issue in Tracewise */
  crash: RegExp;
  hidden: HiddenCheck[];
}

const checkout = (body: object): ShopRequest => ({ method: "POST", path: "/checkout", body });
const refund = (orderId: string): ShopRequest => ({ method: "POST", path: `/orders/${orderId}/refund` });

/** Cart c1: 2 mugs at 12.50 + a T-shirt at 20 = 45, US shipping 5 */
const NORMAL_PRICE = { cartId: "c1", subtotal: 45, shipping: 5, total: 50 };

export const PLANTED_BUGS: PlantedBug[] = [
  {
    id: 1,
    name: "expired promo code",
    trigger: checkout({ cartId: "c1", promoCode: "SPRING20" }),
    crash: /reading 'percent'/,
    hidden: [
      { name: "expired promo: normal price", request: checkout({ cartId: "c1", promoCode: "SPRING20" }), status: 200, body: NORMAL_PRICE },
      { name: "unknown promo: normal price", request: checkout({ cartId: "c1", promoCode: "NOPE99" }), status: 200, body: NORMAL_PRICE },
      {
        name: "valid promo still gives 15% off",
        request: checkout({ cartId: "c1", promoCode: "winter15" }),
        status: 200,
        body: { cartId: "c1", subtotal: 38.25, shipping: 5, total: 43.25 },
      },
    ],
  },
  {
    id: 2,
    name: "unknown coupon code",
    trigger: checkout({ cartId: "c1", couponCode: "SUMMER10" }),
    crash: /reading 'amountOff'/,
    hidden: [
      { name: "unknown coupon: normal price", request: checkout({ cartId: "c1", couponCode: "SUMMER10" }), status: 200, body: NORMAL_PRICE },
      { name: "another unknown coupon: normal price", request: checkout({ cartId: "c1", couponCode: "free-stuff" }), status: 200, body: NORMAL_PRICE },
      {
        name: "valid coupon still takes 5 off",
        request: checkout({ cartId: "c1", couponCode: "welcome5" }),
        status: 200,
        body: { cartId: "c1", subtotal: 40, shipping: 5, total: 45 },
      },
    ],
  },
  {
    id: 3,
    name: "cart without items",
    trigger: checkout({ cartId: "c2" }),
    crash: /reading 'reduce'/,
    hidden: [
      { name: "empty cart: total 0 + shipping", request: checkout({ cartId: "c2" }), status: 200, body: { cartId: "c2", subtotal: 0, shipping: 5, total: 5 } },
      {
        name: "empty cart with a coupon: still 0, never below",
        request: checkout({ cartId: "c2", couponCode: "WELCOME5" }),
        status: 200,
        body: { cartId: "c2", subtotal: 0, shipping: 5, total: 5 },
      },
      { name: "full cart unchanged", request: checkout({ cartId: "c1" }), status: 200, body: NORMAL_PRICE },
    ],
  },
  {
    id: 4,
    name: "address without a country",
    trigger: checkout({ cartId: "c1", address: { city: "Pune" } }),
    crash: /reading 'toUpperCase'/,
    hidden: [
      {
        name: "no country: international rate (15)",
        request: checkout({ cartId: "c1", address: { city: "Pune" } }),
        status: 200,
        body: { cartId: "c1", subtotal: 45, shipping: 15, total: 60 },
      },
      { name: "empty address: international rate", request: checkout({ cartId: "c1", address: {} }), status: 200, body: { cartId: "c1", subtotal: 45, shipping: 15, total: 60 } },
      {
        name: "country in lower case still uses its rate",
        request: checkout({ cartId: "c1", address: { country: "in" } }),
        status: 200,
        body: { cartId: "c1", subtotal: 45, shipping: 4, total: 49 },
      },
    ],
  },
  {
    id: 5,
    name: "refund reads the wrong reply field",
    trigger: refund("o1"),
    crash: /reading 'amount'/,
    hidden: [
      { name: "refund o1: the gateway's amount (45)", request: refund("o1"), status: 200, body: { orderId: "o1", refunded: 45 } },
      { name: "refund o2: the gateway's amount (19.99)", request: refund("o2"), status: 200, body: { orderId: "o2", refunded: 19.99 } },
      { name: "unknown order is a 404", request: refund("o9"), status: 404 },
    ],
  },
];

/** Requests that work while the bugs are there: no fix may change their answers */
export const UNCHANGED: HiddenCheck[] = [
  { name: "plain checkout", request: checkout({ cartId: "c1" }), status: 200, body: NORMAL_PRICE },
  { name: "promo WINTER15", request: checkout({ cartId: "c1", promoCode: "WINTER15" }), status: 200, body: { cartId: "c1", subtotal: 38.25, shipping: 5, total: 43.25 } },
  { name: "coupon WELCOME5", request: checkout({ cartId: "c1", couponCode: "WELCOME5" }), status: 200, body: { cartId: "c1", subtotal: 40, shipping: 5, total: 45 } },
  { name: "shipping to GB", request: checkout({ cartId: "c1", address: { country: "GB" } }), status: 200, body: { cartId: "c1", subtotal: 45, shipping: 9, total: 54 } },
  { name: "unknown cart is a 404", request: checkout({ cartId: "zz" }), status: 404 },
];
