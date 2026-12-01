import { describe, expect, test } from 'bun:test';
import { campaignItem, calculateCouponDiscountAmount, freeSetDiscount } from '../supabase/functions/_shared/blackweek';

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