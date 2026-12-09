import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// ゲーム版の D1 は migrations_games（wrangler.toml の [env.games]）。共用の migrations を足したら、同じ名前・同じ中身で写すこと
describe('migrations_games', () => {
  it('共用の migrations をすべて同じ中身で持つ（ゲーム版だけの分は 0013 以降の _games_）', () => {
    for (const f of readdirSync('migrations').filter((x) => x.endsWith('.sql'))) {
      expect(readFileSync(`migrations_games/${f}`, 'utf8'), f).toBe(readFileSync(`migrations/${f}`, 'utf8'));
    }
    const extra = readdirSync('migrations_games').filter((x) => !readdirSync('migrations').includes(x));
    expect(extra.every((x) => x.includes('_games_'))).toBe(true);
  });
});
