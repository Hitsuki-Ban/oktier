// この回（Actions の 1 回の巡回）で外部 API をどれだけ使ったか。ログと、呼び出しの上限・停止に使う。
// ドメインはジョブごとに作り直すので、数はモジュールに置く。
export const usage = {
  yahoo: { calls: 0, max: Infinity, n429: 0, stopped: false },
  keepa: { calls: 0, consumed: 0, left: undefined as number | undefined, deals: 0, dealAsins: 0 }
};

export function resetUsage(yahooMax = Infinity) {
  Object.assign(usage.yahoo, { calls: 0, max: yahooMax, n429: 0, stopped: false });
  Object.assign(usage.keepa, { calls: 0, consumed: 0, left: undefined, deals: 0, dealAsins: 0 });
}
