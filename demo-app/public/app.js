// The demo shop's page code. Served by the api service (npm run api).
// The SDK file is served from /tracewise/ (the built browser SDK in sdk/dist).
import Tracewise from "/tracewise/browser/index.js";

// The page is served at / and /cart. Start at / every time (also after a reload on /cart),
// so Checkout's move to /cart is always a page change the SDK records ("/ → /cart").
// Done before init(), so this reset itself is not a breadcrumb.
if (location.pathname !== "/") history.replaceState({}, "", "/");

Tracewise.init({ ...window.TRACEWISE_CONFIG, service: "web", environment: "development" });
Tracewise.setUser({ id: "user_web" });

const output = document.getElementById("output");
const show = (text) => {
  output.textContent = text;
};

// 1. Checkout: the page calls the api, the api calls payments, payments
//    crashes. The page then throws. In Tracewise, the browser error carries the
//    same request ID as the backend crash and logs.
document.getElementById("checkout").addEventListener("click", async () => {
  history.pushState({}, "", "/cart");
  console.log("Cart has 3 items");
  show("Checking out...");

  const res = await fetch("/checkout", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ userId: "user_web" }),
  });

  if (!res.ok) {
    show(`Checkout failed with ${res.status}. Tracewise has the details (request ${res.headers.get("x-request-id")}).`);
    throw new Error(`Checkout failed with ${res.status}`);
  }
  show("Paid!");
});

// 2. A plain bug in the page: no saved cart, so `cart` is null
document.getElementById("broken-cart").addEventListener("click", () => {
  const cart = JSON.parse(localStorage.getItem("tracewise-demo-cart") ?? "null");
  show(`Items in cart: ${cart.items.length}`);
});

// 3. A promise nobody handles
document.getElementById("coupon-timeout").addEventListener("click", () => {
  show("Applying coupon...");
  new Promise((_, reject) => setTimeout(() => reject(new Error("Coupon service timed out")), 100));
});
