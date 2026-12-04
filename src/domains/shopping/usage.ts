// この回（Actions の 1 回の巡回）で外部 API をどれだけ使ったか。ログと、呼び出しの上限・停止に使う。
// ドメインはジョブごとに作り直すので、数はモジュールに置く。
export const usage = {
  // last = 最後に Yahoo! を呼び終えた時刻。ジョブごとにアダプタを作り直すので、間隔はここで守る
  yahoo: { calls: 0, max: Infinity, n429: 0, backoffs: 0, stopped: false, last: 0 },
  keepa: { calls: 0, consumed: 0, left: undefined as number | undefined, deals: 0, dealAsins: 0, batched: 0 }
};

export function resetUsage(yahooMax = Infinity) {
  Object.assign(usage.yahoo, { calls: 0, max: yahooMax, n429: 0, backoffs: 0, stopped: false, last: 0 });
  Object.assign(usage.keepa, { calls: 0, consumed: 0, left: undefined, deals: 0, dealAsins: 0, batched: 0 });
}
