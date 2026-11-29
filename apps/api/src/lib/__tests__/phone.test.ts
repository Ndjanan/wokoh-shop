import { describe, expect, it } from 'vitest';
import { isCameroonMobile, isE164, normalizePhone, toDigits } from '../phone';

describe('normalizePhone', () => {
  it.each([
    ['670000011', '+237670000011'],
    ['6 70 00 00 11', '+237670000011'],
    ['0670000011', '+237670000011'],
    ['237670000011', '+237670000011'],
    ['+237670000011', '+237670000011'],
    ['+237 670-000-011', '+237670000011'],
    ['00237 670 000 011', '+237670000011'],
    ['(+237) 670.000.011', '+237670000011'],
    ['+237222000000', '+237222000000'], // fixe
    ['+33 6 12 34 56 78', '+33612345678'],
    ['33612345678', '+33612345678'],
    [670000011, '+237670000011']
  ])('%s -> %s', (input, expected) => {
    expect(normalizePhone(input)).toBe(expected);
  });

  it.each([
    '', '   ', 'abc', '67000', '+237 67000001', '+2376700000111', '+0123456789', '12345',
    '+237+670000011', '670000011x', '+1', null, undefined, {}, '1'.repeat(41)
  ])('rejette %j', (input) => {
    expect(normalizePhone(input as unknown)).toBeNull();
  });

  it('est idempotent', () => {
    const n = normalizePhone('670 000 011')!;
    expect(normalizePhone(n)).toBe(n);
  });

  it('isE164 / isCameroonMobile / toDigits', () => {
    expect(isE164('+237670000011')).toBe(true);
    expect(isE164('670000011')).toBe(false);
    expect(isCameroonMobile('690 00 00 00')).toBe(true);
    expect(isCameroonMobile('+237222000000')).toBe(false);
    expect(toDigits('+237670000011')).toBe('237670000011');
  });
});
