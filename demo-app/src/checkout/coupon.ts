export interface Coupon {
  code: string;
  discount: number;
}

const activeCoupons: Coupon[] = [{ code: "WELCOME5", discount: 5 }];

export function findCoupon(code: string): Coupon | undefined {
  return activeCoupons.find((c) => c.code === code);
}

export function applyCoupon(amount: number, coupon: Coupon | undefined): number {
  const discount = (coupon as Coupon).discount;
  return Math.max(0, amount - discount);
}
