export const BLACK_WEEK = {
  earlyStart: Date.parse('2026-11-23T00:00:00-03:00'),
  publicStart: Date.parse('2026-11-24T00:00:00-03:00'),
  lastDay: Date.parse('2026-11-30T00:00:00-03:00'),
  end: Date.parse('2026-12-01T00:00:00-03:00'),
  revivalStart: Date.parse('2026-12-01T14:07:00-03:00'),
  revivalLastDay: Date.parse('2026-12-02T00:00:00-03:00'),
  revivalEnd: Date.parse('2026-12-03T00:00:00-03:00'),
};
export function accessExpiry(now: number): number | null {
  if (now >= BLACK_WEEK.earlyStart && now < BLACK_WEEK.publicStart) return BLACK_WEEK.publicStart;
  if (now >= BLACK_WEEK.revivalStart && now < BLACK_WEEK.revivalEnd) return BLACK_WEEK.revivalEnd;
  return null;
}
export function campaignPhase(now: number, earlyAccess = false) {
  if (now >= BLACK_WEEK.revivalStart && now < BLACK_WEEK.revivalEnd) return earlyAccess ? 'early' : 'off';
  if (now >= BLACK_WEEK.publicStart && now < BLACK_WEEK.end) return 'public';
  if (now >= BLACK_WEEK.earlyStart && now < BLACK_WEEK.publicStart) return earlyAccess ? 'early' : 'teaser';
  return 'off';
}
export function isSet(category?: string | null, name?: string) {
  return ['conjuntos', 'looks-prontos'].includes(category?.trim().toLowerCase() || '') && (name === undefined || /^conjunto\b/i.test(name.trim()));
}
export function isClothing(category?: string | null, name?: string) {
  const slug = category?.trim().toLowerCase() || '';
  if (['acessorios', 'accessories', 'cartao-presente', 'gift-cards'].includes(slug)) return false;
  if (/^(bon[eé]|headband|ecobag|cart[aã]o\s+presente)(?:\s|$)/i.test(name?.trim() || '')) return false;
  return /^(conjunto|top|short|legging|macaquinho|macac[aã]o|jaqueta|cal[cç]a|camiseta|regata|blusa|bermuda|saia|vestido|body)\b/i.test(name?.trim() || '')
    || ['conjuntos', 'looks-prontos', 'tops', 'shorts', 'leggings', 'roupas', 'feminino'].includes(slug);
}
export interface CampaignItem { price: number; quantity: number; eligible: boolean; group?: 'set' | 'individual' }
export type CouponDiscountType = 'percentage' | 'fixed' | 'free_set';
export function campaignItem(price: number, quantity: number, category?: string | null, name?: string): CampaignItem {
  return { price, quantity, eligible: isClothing(category, name), group: isSet(category, name) || /^conjunto\b/i.test(name?.trim() || '') ? 'set' : 'individual' };
}
export function freeSetDiscount(items: CampaignItem[]) {
  const setPrices: number[] = [];
  for (const item of items) {
    if (item.group !== 'set' || !Number.isFinite(item.price) || item.price <= 0 || !Number.isInteger(item.quantity) || item.quantity < 1) continue;
    setPrices.push(Math.round(item.price * 100));
  }
  if (setPrices.length === 0) return 0;
  return Math.min(...setPrices) / 100;
}
export function calculateCouponDiscountAmount(
  coupon: { discount_type: CouponDiscountType; discount_value: number } | null | undefined,
  subtotal: number,
  items: CampaignItem[],
) {
  if (!coupon) return 0;
  if (coupon.discount_type === 'free_set') return freeSetDiscount(items);
  if (coupon.discount_type === 'percentage') return (subtotal * coupon.discount_value) / 100;
  return Math.min(coupon.discount_value, subtotal);
}
export function normalizeCouponEmail(email: string | null | undefined) {
  return (email ?? '').trim().toLowerCase();
}
export function couponEmailList(value: string | null | undefined) {
  return [...new Set((value ?? '').split(/[,;\n\r]+/).map(normalizeCouponEmail).filter(Boolean))];
}
export function couponEmailUsageAllowed(limit: number | null | undefined, uses: number) {
  return limit == null || uses < limit;
}
export function isCouponEmailAllowed(
  allowedEmail: string | null | undefined,
  customerEmail: string | null | undefined,
) {
  const required = couponEmailList(allowedEmail);
  if (required.length === 0) return true;
  const provided = normalizeCouponEmail(customerEmail);
  return Boolean(provided) && required.includes(provided);
}
export function setPairDiscount(items: CampaignItem[], active: boolean, hasCoupon = false) {
  if (!active || hasCoupon) return 0;
  const groups: Record<'set' | 'individual', number[]> = { set: [], individual: [] };
  for (const item of items) {
    if (!item.eligible || !Number.isFinite(item.price) || item.price < 0 || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 1000) continue;
    for (let n = 0; n < item.quantity; n++) groups[item.group || 'individual'].push(Math.round(item.price * 100));
  }
  let discount = 0;
  const remaining: number[] = [];
  // Pair sets together first, then individual garments, irrespective of collection.
  for (const prices of [groups.set, groups.individual]) {
    prices.sort((a, b) => b - a);
    for (let index = 1; index < prices.length; index += 2) discount += prices[index];
    if (prices.length % 2 === 1) remaining.push(prices[prices.length - 1]);
  }
  // A leftover set and garment still qualify as the final clothing pair.
  if (remaining.length === 2) discount += Math.min(...remaining);
  return discount / 100;
}
export function eligibleCount(items: CampaignItem[]) {
  return items.reduce((sum, item) => sum + (item.eligible ? item.quantity : 0), 0);
}
export function needsCouponConfirmation(items: CampaignItem[], active: boolean) {
  return active && eligibleCount(items) >= 2;
}
export function paymentTotal(subtotal: number, shipping: number, promotion: number, coupon: number, giftCard: number) {
  // A valid coupon always replaces (never adds to) the campaign discount.
  const discount = coupon > 0 ? coupon : promotion;
  const gift = Math.min(giftCard, Math.max(0, subtotal - discount));
  return { discount, giftCard: gift, total: Math.round(Math.max(0, subtotal - discount - gift + shipping) * 100) / 100 };
}
export function interestFree(total: number, installments: number, campaignActive: boolean) {
  return installments === 1 || (installments <= 3 && (campaignActive || total >= 180));
}
