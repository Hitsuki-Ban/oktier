import { describe, expect, it } from 'vitest';
import { classify } from '../src/domains/shopping/kind';
import { capTier, type Metrics } from '../src/engine';

describe('実体のない物・付属品の見当', () => {
  it('レンタル・チャージ・ギフト券などは実体のない物', () => {
    expect(classify({ title: '365チャージWiFi 100GB' }).virtual).toBe(true);
    expect(classify({ title: 'WiFiレンタル ポケットwifi 1日' }).virtual).toBe(true);
    expect(classify({ title: 'SoftBank ポケットWi-Fi', leaf: 'WiFi（レンタル）' }).virtual).toBe(true);
    expect(classify({ title: 'Amazonギフトカード 5000円' }).virtual).toBe(true);
  });
  it('ふつうの物、「SIMフリー」や「急速充電」は物', () => {
    for (const title of ['TP-Link AX3000 Wi-Fi 6 ルーター', 'SIMフリー スマートフォン 128GB', 'PD 急速充電器 65W', 'ポイント10倍 電子レンジ 17L']) {
      expect(classify({ title, leaf: '家電' })).toEqual({ virtual: false, accessory: false });
    }
  });
  it('特定の製品専用の物は付属品', () => {
    expect(classify({ title: 'iPhone 16 専用 ケース' }).accessory).toBe(true);
    expect(classify({ title: 'ブラウン 替えブラシ 互換' }).accessory).toBe(true);
  });
  it('AI の判定があればそちらを優先する（ジャンルがレンタルなら実体なし）', () => {
    expect(classify({ title: '専用ケース付き イヤホン', ai: { virtual: false, accessory: false } })).toEqual({ virtual: false, accessory: false });
    expect(classify({ title: 'ルーター', ai: { virtual: true, accessory: false } }).virtual).toBe(true);
    expect(classify({ title: 'ルーター', leaf: 'WiFi（レンタル）', ai: { virtual: false, accessory: false } }).virtual).toBe(true);
  });
});

describe('Tier の上限', () => {
  const m = (usualSrc: 'history' | 'market') => ({ usualSrc } as Metrics);
  it('実体のない物・付属品は最高 B', () => {
    expect(capTier('S', { m: m('history'), shops: 3, virtual: true })).toBe('B');
    expect(capTier('A', { m: m('history'), shops: 3, accessory: true })).toBe('B');
    // レビュー 0 件は最高 B。1 件でもあれば、件数が分からない（undefined）ときは今までどおり
    expect(capTier('S', { m: m('history'), shops: 3, reviews: 0 })).toBe('B');
    expect(capTier('A', { m: m('history'), shops: 3, reviews: 0 })).toBe('B');
    expect(capTier('B', { m: m('history'), shops: 3, reviews: 0 })).toBe('B');
    expect(capTier('S', { m: m('history'), shops: 3, reviews: 1 })).toBe('S');
    expect(capTier('S', { m: m('history'), shops: 3 })).toBe('S');
    expect(capTier('B', { m: m('history'), virtual: true })).toBe('B');
    expect(capTier('T', { m: m('history'), virtual: true })).toBe('T');
  });
  it('S は価格履歴あり・2 店以上のときだけ', () => {
    expect(capTier('S', { m: m('history'), shops: 2 })).toBe('S');
    expect(capTier('S', { m: m('history'), shops: 1 })).toBe('A');
    expect(capTier('S', { m: m('market'), shops: 3 })).toBe('A');
  });
});
