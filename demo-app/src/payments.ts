// "payments" service (port 5002). Called by the api service.
//
// It has a real bug, on purpose: the coupon "SUMMER10" has expired, so
// findCoupon() returns undefined, and applyCoupon() reads `.discount` of it:
//   TypeError: Cannot read properties of undefined (reading 'discount')
// Tracewise should show this crash together with the api's logs for the same
// request, and the source lines of applyCoupon.
import express from "express";
import Tracewise from "tracewise-sdk";
import { startTracewise } from "./tracewise.js";
import { applyCoupon, findCoupon } from "./checkout/coupon.js";

startTracewise("payments");

const PORT = Number(process.env["PAYMENTS_PORT"] ?? 5002);
const app = express();

app.use(express.json());
app.use(Tracewise.requestHandler());

app.post("/charge", (req, res) => {
  const { orderId, amount, userId, couponCode } = req.body ?? {};
  Tracewise.setUser({ id: String(userId ?? "anonymous") });

  console.log(`Charging card for order ${orderId}`);
  const coupon = findCoupon(couponCode ?? "SUMMER10");
  if (!coupon) console.warn("Coupon lookup returned nothing");

  const total = applyCoupon(Number(amount ?? 0), coupon);
  console.log(`Charged ${total} for order ${orderId}`);
  res.json({ orderId, charged: total });
});

app.use(Tracewise.errorHandler());
app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  res.status(500).json({ error: err.message, requestId: res.getHeader("x-request-id") });
});

app.listen(PORT, () => console.log(`payments service on http://localhost:${PORT}`));
