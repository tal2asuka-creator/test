# 人気株マーケット

ユーザーが自由に定義した「株」を売り買いし、各株の人気度(発行株全体に占める割合)をリアルタイムに表示するサイトです。
GitHub Pages で公開できる静的サイトで、データは Firebase (Cloud Firestore) に保存します。

## 1. まず試す(デモモード)

`index.html` をダブルクリックしてブラウザで開くだけで動きます。
Firebase 未設定の間は「デモモード」となり、データはそのブラウザ内だけに保存されます(他の人とは共有されません)。

## 2. Firebase を設定する(全員でデータを共有するため・無料)

1. https://console.firebase.google.com/ で「プロジェクトを作成」(Google アナリティクスはオフで可)
2. 左メニュー「構築」→「Firestore Database」→「データベースを作成」
   - ロケーション: `asia-northeast1 (東京)` など
   - 「本番環境モード」で開始
3. Firestore の「ルール」タブを開き、このフォルダの `firestore.rules` の中身を貼り付けて「公開」
4. プロジェクトの概要(歯車アイコン)→「プロジェクトの設定」→「マイアプリ」で **ウェブアプリ(</>)** を追加
5. 表示された `firebaseConfig` の値を `firebase-config.js` に貼り付け

```js
window.FIREBASE_CONFIG = {
  apiKey: "AIza...",
  authDomain: "xxxx.firebaseapp.com",
  projectId: "xxxx",
  storageBucket: "xxxx.appspot.com",
  messagingSenderId: "1234567890",
  appId: "1:1234567890:web:abcdef",
};
```

※ `apiKey` は公開しても問題ない値です(アクセス制御は Firestore のルールで行います)。

## 3. GitHub Pages で公開する

1. GitHub で新しいリポジトリを作成(Public)
2. このフォルダのファイルをすべてアップロード(`index.html` がリポジトリの一番上に来るように)
3. リポジトリの Settings → Pages → Source を「Deploy from a branch」、Branch を `main` / `(root)` にして Save
4. 数分後、`https://<ユーザー名>.github.io/<リポジトリ名>/` で公開されます

## ルール

- **人気度** = その株の発行株数 ÷ 全株の発行株数合計
- **1株価格** = 人気度 × 1000pt
- 取引は「取引前と取引後の人気度の平均」で計算した価格で約定(大量に買って自分で価格を吊り上げる分を織り込むため)
- 売却時の損益 = 売却額 − 平均取得単価 × 売却株数
- **含み損益** = 保有株の現在評価額 − 取得額。他の人が別の株を買うと自分の株の占有率が下がり、評価額も下がります

## 値動きグラフ

「株の人気度」「ユーザーの収支」をタブで切り替えて表示します。グラフは取引履歴を最初から再計算して作るため、過去の取引もすべて反映されます。

- 銘柄が9つ以上あるときは、人気度の上位7銘柄と「その他」を表示
- ユーザーは収支の上位8人(選択中のあなたは必ず含め、太線で表示)
- 取引が300件を超えると、表示点数を間引きます
- 線の色は登録順で決まるので、順位が入れ替わっても同じ株は同じ色のままです

価格の計算式は `logic.js` の `PRICE_BASE` と `calcTrade` で変更できます。

## 注意

ログインなしの仕組みなので、誰でも任意のユーザー名で取引できます。また、ブラウザの開発者ツールなどを使えば、Firestore のデータを直接書き換えることも可能です。仲間内で遊ぶ用途を想定しています。

グラフ表示のため、ページを開くたびに全取引履歴を Firestore から読み込みます。無料枠は1日あたり5万回の読み取りなので、取引が数千件・閲覧者が多数になると上限に近づく可能性があります。

データをリセットしたいときは、Firebase コンソールの Firestore で `users` `stocks` `trades` `meta` コレクションを削除してください。

## ファイル構成

- `index.html` … 画面
- `style.css` … デザイン
- `app.js` … 画面の動作
- `logic.js` … 価格計算・集計
- `history-chart.js` … 値動きグラフ(Chart.js を使用)
- `backend.js` … データ保存(Firebase / デモモード)
- `firebase-config.js` … Firebase の接続設定(要編集)
- `firestore.rules` … Firestore のセキュリティルール(Firebase コンソールに貼り付ける)
