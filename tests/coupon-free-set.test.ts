import { describe, expect, test } from 'bun:test';
import { campaignItem, calculateCouponDiscountAmount, freeSetDiscount, isCouponEmailAllowed, couponEmailList, couponEmailUsageAllowed } from '../supabase/functions/_shared/blackweek';

describe('free_set coupon', () => {
  test('discounts the full price of 1 set in the cart', () => {
    const items = [campaignItem(299.9, 1, 'conjuntos', 'Conjunto Essential')];
    expect(freeSetDiscount(items)).toBe(299.9);
    expect(calculateCouponDiscountAmount({ discount_type: 'free_set', discount_value: 1 }, 299.9, items)).toBe(299.9);
  });

  test('discounts only 1 set when multiple sets are in the cart', () => {
    const items = [
      campaignItem(329.9, 1, 'conjuntos', 'Conjunto Daily'),
      campaignItem(299.9, 2, 'conjuntos', 'Conjunto Essential'),
    ];
    expect(freeSetDiscount(items)).toBe(299.9);
  });

  test('discounts only the set when mixed with tops and accessories', () => {
    const items = [
      campaignItem(149.9, 1, 'tops', 'Top Daily'),
      campaignItem(89.9, 1, 'acessorios', 'Boné Vitz'),
      campaignItem(299.9, 1, 'conjuntos', 'Conjunto Essential'),
    ];
    expect(calculateCouponDiscountAmount({ discount_type: 'free_set', discount_value: 1 }, 539.7, items)).toBe(299.9);
  });

  test('returns 0 when the cart has no sets', () => {
    const items = [
      campaignItem(149.9, 2, 'tops', 'Top Daily'),
      campaignItem(89.9, 1, 'acessorios', 'Boné Vitz'),
    ];
    expect(freeSetDiscount(items)).toBe(0);
  });
});

describe('coupon allowed_email restriction', () => {
  test('allows each listed email, but not an unlisted address', () => {
    const list = 'primeira@exemplo.com, SEGUNDA@exemplo.com\nterceira@exemplo.com;quarta@exemplo.com';
    for (const email of couponEmailList(list)) expect(isCouponEmailAllowed(list, email)).toBe(true);
    expect(isCouponEmailAllowed(list, 'outra@exemplo.com')).toBe(false);
  });
  test('deduplicates and normalizes authorized emails', () => {
    expect(couponEmailList(' A@exemplo.com, a@exemplo.com\n B@exemplo.com ')).toEqual(['a@exemplo.com', 'b@exemplo.com']);
  });
  test('one use per email blocks the second use but not a different email with zero uses', () => {
    expect(couponEmailUsageAllowed(1, 0)).toBe(true);
    expect(couponEmailUsageAllowed(1, 1)).toBe(false);
    expect(couponEmailUsageAllowed(1, 2)).toBe(false);
  });
  test('an unset per-email limit remains unlimited', () => {
    expect(couponEmailUsageAllowed(null, 40)).toBe(true);
  });
  test('allows any email when coupon has no email restriction', () => {
    expect(isCouponEmailAllowed(null, 'qualquer@usevitz.com')).toBe(true);
    expect(isCouponEmailAllowed('', '')).toBe(true);
  });

  test('matches email ignoring case and surrounding spaces', () => {
    expect(isCouponEmailAllowed('ganhadora@gmail.com', '  Ganhadora@Gmail.COM ')).toBe(true);
  });

  test('rejects missing or different email when coupon is restricted', () => {
    expect(isCouponEmailAllowed('ganhadora@gmail.com', 'outra@gmail.com')).toBe(false);
    expect(isCouponEmailAllowed('ganhadora@gmail.com', '')).toBe(false);
    expect(isCouponEmailAllowed('ganhadora@gmail.com', null)).toBe(false);
  });
});