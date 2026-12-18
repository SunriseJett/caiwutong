import { describe, expect, it } from 'vitest';
import {
  centsToChineseUpper,
  computeTravelNetPayable,
  formatCentsToYuan,
  parseYuanToCents,
} from '../money.js';

describe('parseYuanToCents', () => {
  it('parses decimal strings accurately without floating point drift', () => {
    expect(parseYuanToCents('19.99')).toBe(1999);
    expect(parseYuanToCents('0.1')).toBe(10);
    expect(parseYuanToCents('1,234.50')).toBe(123450);
    expect(parseYuanToCents('0')).toBe(0);
    expect(parseYuanToCents('0.00')).toBe(0);
    expect(parseYuanToCents('-250.5')).toBe(-25050);
    expect(parseYuanToCents(' 100 ')).toBe(10000);
    expect(parseYuanToCents(19.99)).toBe(1999);
    expect(parseYuanToCents(100)).toBe(10000);
  });

  it('throws on invalid monetary inputs', () => {
    expect(() => parseYuanToCents('')).toThrow();
    expect(() => parseYuanToCents('   ')).toThrow();
    expect(() => parseYuanToCents('abc')).toThrow();
    expect(() => parseYuanToCents('12.345')).toThrow();
    expect(() => parseYuanToCents('1,23.45')).toThrow();
    expect(() => parseYuanToCents('.50')).toThrow();
    expect(() => parseYuanToCents('10.')).toThrow();
    expect(() => parseYuanToCents(Number.NaN)).toThrow();
    expect(() => parseYuanToCents(Number.POSITIVE_INFINITY)).toThrow();
  });
});

describe('formatCentsToYuan', () => {
  it('formats integer cents with thousands separators and two decimal places', () => {
    expect(formatCentsToYuan(0)).toBe('0.00');
    expect(formatCentsToYuan(1999)).toBe('19.99');
    expect(formatCentsToYuan(123450)).toBe('1,234.50');
    expect(formatCentsToYuan(-20000)).toBe('-200.00');
    expect(formatCentsToYuan(-5)).toBe('-0.05');
  });

  it('throws on non-integer cents', () => {
    expect(() => formatCentsToYuan(12.5)).toThrow();
    expect(() => formatCentsToYuan(Number.NaN)).toThrow();
  });
});

describe('centsToChineseUpper', () => {
  it('converts boundary and negative cent values to standard Chinese uppercase currency', () => {
    expect(centsToChineseUpper(0)).toBe('零元整');
    expect(centsToChineseUpper(100050)).toBe('壹仟元零伍角整');
    expect(centsToChineseUpper(1005000)).toBe('壹万零伍拾元整');
    expect(centsToChineseUpper(10000000)).toBe('壹拾万元整');
    expect(centsToChineseUpper(12345)).toBe('壹佰贰拾叁元肆角伍分');
    expect(centsToChineseUpper(120)).toBe('壹元贰角整');
    expect(centsToChineseUpper(-25050)).toBe('负贰佰伍拾元零伍角整');
  });

  it('handles small fen-only, jiao-only, and yi-scale values', () => {
    expect(centsToChineseUpper(5)).toBe('伍分');
    expect(centsToChineseUpper(50)).toBe('伍角整');
    expect(centsToChineseUpper(55)).toBe('伍角伍分');
    expect(centsToChineseUpper(105)).toBe('壹元零伍分');
    expect(centsToChineseUpper(10000000000)).toBe('壹亿元整');
    expect(centsToChineseUpper(10000000100)).toBe('壹亿零壹元整');
    expect(centsToChineseUpper(10100000)).toBe('壹拾万零壹仟元整');
  });
});

describe('computeTravelNetPayable', () => {
  it('computes net payable or refundable amount in integer cents', () => {
    expect(computeTravelNetPayable(30000, 50000)).toBe(-20000);
    expect(computeTravelNetPayable(50000, 30000)).toBe(20000);
    expect(computeTravelNetPayable(30000, 0)).toBe(30000);
  });

  it('throws on negative or non-integer inputs', () => {
    expect(() => computeTravelNetPayable(-100, 0)).toThrow();
    expect(() => computeTravelNetPayable(100, -10)).toThrow();
    expect(() => computeTravelNetPayable(10.5, 0)).toThrow();
  });
});
