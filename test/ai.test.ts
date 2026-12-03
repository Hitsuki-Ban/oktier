import { describe, expect, it } from 'vitest';
import { AI_SCHEMA, parseAi } from '../src/ai';

describe('AI の応答を読む', () => {
  it('構造化出力の仕様（{k, v}）も、前の形（[項目, 値]）も読む', () => {
    const base = { name: 'TP-Link Wi-Fi 6 ルーター', kind: 'ルーター', virtual: false, accessory: false, tags: ['Wi-Fi 6'], desc: '家の回線を速くしたい人に', ser: 'new' };
    expect(parseAi(JSON.stringify({ ...base, specs: [{ k: '規格', v: 'Wi-Fi 6' }, { k: '', v: 'x' }] }))?.specs).toEqual([['規格', 'Wi-Fi 6']]);
    expect(parseAi(JSON.stringify({ ...base, specs: [['規格', 'Wi-Fi 6']] }))?.specs).toEqual([['規格', 'Wi-Fi 6']]);
    expect(parseAi('{"name":')).toBeNull();
  });

  it('スキーマは strict で、必須の項目がそろっている', () => {
    expect(AI_SCHEMA.strict).toBe(true);
    expect([...AI_SCHEMA.schema.required].sort()).toEqual(Object.keys(AI_SCHEMA.schema.properties).sort());
  });
});
