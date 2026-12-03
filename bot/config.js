// 界隈市場 BOT の設定
// ここを書き換えて GitHub にアップロードすると、次回の実行から反映されます。
//
// share   : 市場規模に対する、その BOT の資金規模の割合(marketLink.enabled のとき)
//           例: 0.05 なら、BOT の総資産が「人間のユーザー全員の総資産の合計 × 5%」になるよう資金を調整
// funds   : marketLink を使わないときに最初に渡す資金(pt)
// BOT にボーナスは配られません(配当は受け取ります)。
// actChance: 1回の実行(30分ごと)で行動する確率
module.exports = {
  // false にすると BOT の売買・予約・資金調整を止める(上場処理と取引の整理=読み取り回数の節約 は続ける)
  trading: true,

  bots: [
    // 値上がりしている株を買い、下がり始めたら・十分もうかったら売る
    { id: "bot-momentum",   name: "BOT・順張り",   share: 0.05, strategy: "momentum",   funds: 200000,  actChance: 0.5 },
    // 下がった株を拾い、少し戻ったら売る
    { id: "bot-contrarian", name: "BOT・逆張り",   share: 0.05, strategy: "contrarian", funds: 200000,  actChance: 0.4 },
    // 配当利回りの高い株を買って長く持つ
    { id: "bot-dividend",   name: "BOT・配当",     share: 0.05, strategy: "dividend",   funds: 200000,  actChance: 0.2 },
    // 上場予定の株を予約し、売却解禁後にもうかっていれば売る
    { id: "bot-ipo",        name: "BOT・IPO",      share: 0.05, strategy: "ipo",        funds: 200000,  actChance: 0.5 },
    // 小さくランダムに売買する(市場ににぎわいを出す)
    { id: "bot-noise",      name: "BOT・きまぐれ", share: 0.02, strategy: "noise",      funds: 100000,  actChance: 0.6 },
    // まれに大量に買って急騰させる/持ち株を一気に売って急落させる
    { id: "bot-whale",      name: "BOT・大口",     share: 0.15, strategy: "whale",      funds: 1000000, actChance: 1 },
  ],

  // 市場規模との連動
  //   市場規模の測り方(basis):
  //     "principal" … 人間のユーザー全員の元手(初期資金 + 受け取ったボーナス)の合計 【おすすめ】
  //                   BOT の売買では増減しないので、「BOT が買う → 株価が上がる → 人の資産が増える →
  //                   BOT の資金が増える → さらに買う」という膨張の連鎖が起きない
  //     "assets"    … 人間のユーザー全員の総資産(所持金 + 株の評価額 + 予約の前払い)の合計
  //     "cash"      … 人間のユーザー全員の所持金の合計
  //   各 BOT の総資産が「市場規模 × share」から tolerance 以上ずれたら、
  //   1回の実行(30分ごと)で、ずれの speed 分だけ所持金を補充/回収する(持ち株は売らない)
  marketLink: {
    enabled: true,
    basis: "principal",
    tolerance: 0.10,   // 10%以上ずれたら調整
    speed: 0.20,       // 1回でずれの20%ずつ近づける
    minFunds: 50000,   // 1体あたりの下限(市場が小さいときも動けるように)
    maxFunds: null,    // 1体あたりの上限(null なら上限なし)
  },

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
