export const TILOPAY_SIGNUP_PLAN = Object.freeze({
  id: 'pro',
  amount: 39900,
  currency: 'CRC'
});

export function canonicalSignupPlan(_requestedPlan: unknown): typeof TILOPAY_SIGNUP_PLAN.id {
  return TILOPAY_SIGNUP_PLAN.id;
}

export function isSupportedTilopayPlan(value: unknown): value is typeof TILOPAY_SIGNUP_PLAN.id {
  return value === TILOPAY_SIGNUP_PLAN.id;
}
