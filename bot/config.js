// 界隈市場 BOT の設定
// ここを書き換えて GitHub にアップロードすると、次回の実行から反映されます。
//
// funds   : 最初に渡す資金(pt)。BOT にボーナスは配られません(配当は受け取ります)。
//           ※ 資金額は仮の値です。BOT を一度作った後に funds を変えても、既存の BOT の所持金は変わりません
//             (変えたい場合は Firestore で BOT の cash を直接書き換えてください)
// actChance: 1回の実行(30分ごと)で行動する確率
module.exports = {
  bots: [
    // 値上がりしている株を買い、下がり始めたら・十分もうかったら売る
    { id: "bot-momentum",   name: "BOT・順張り",   strategy: "momentum",   funds: 200000,  actChance: 0.5 },
    // 下がった株を拾い、少し戻ったら売る
    { id: "bot-contrarian", name: "BOT・逆張り",   strategy: "contrarian", funds: 200000,  actChance: 0.4 },
    // 配当利回りの高い株を買って長く持つ
    { id: "bot-dividend",   name: "BOT・配当",     strategy: "dividend",   funds: 200000,  actChance: 0.2 },
    // 上場予定の株を予約し、売却解禁後にもうかっていれば売る
    { id: "bot-ipo",        name: "BOT・IPO",      strategy: "ipo",        funds: 200000,  actChance: 0.5 },
    // 小さくランダムに売買する(市場ににぎわいを出す)
    { id: "bot-noise",      name: "BOT・きまぐれ", strategy: "noise",      funds: 100000,  actChance: 0.6 },
    // まれに大量に買って急騰させる/持ち株を一気に売って急落させる
    { id: "bot-whale",      name: "BOT・大口",     strategy: "whale",      funds: 1000000, actChance: 1 },
  ],

  // 大口イベント: 1回の実行(30分ごと)で起きる確率。0.007 なら 1日48回 × 0.7% ≒ 3日に1回ほど
  whaleChance: 0.007,
  // 大口の急騰イベントで使う資金の割合(所持金に対して)
  whaleBuyShare: [0.4, 0.7],

  // 1回の購入に使う資金の割合(所持金に対して) [最小, 最大]
  buyShare: {
    momentum: [0.05, 0.12],
    contrarian: [0.05, 0.10],
    dividend: [0.08, 0.15],
    ipo: [0.05, 0.10],      // 予約の前払いに使う割合
    noise: [0.02, 0.05],
  },
  // 利益確定・損切りの基準(含み損益率)
  takeProfit: { momentum: 0.25, contrarian: 0.12, ipo: 0.15 },
};
