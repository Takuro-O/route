# さいふにやさしいルート検索

高速料金の上限を決めて、その範囲で一番速い車のルートを探すWebアプリです。HTML1ファイルで動きます。

## 使い方

1. `index.html` をブラウザで開きます(GitHub Pagesで公開すると、URL共有も使えます)。
2. Google MapsのAPIキーを入力します。キーはブラウザにだけ保存され、このリポジトリには含まれません。
3. 出発地と目的地、高速料金の上限を決めて検索します。

## 必要なAPI

Google Cloudで請求先アカウントを登録し、次の3つを有効にしてください。

- Maps JavaScript API
- Routes API
- Places API (New)

APIキーには、利用するAPIの制限と、公開する場合はHTTPリファラの制限を付けてください。

## 機能

- 上限内で最速のルートを表示し、料金ゲージで上限との差を見せます
- 上限を超えるルートに「あと◯円で◯分短縮」を表示します
- 料金と時間の比較グラフ
- 経由地の追加(最大3か所)
- 高速の乗り降りを調整する実験機能(ボタンを押したときだけAPIを約25回呼びます)
- 検索履歴とお気に入り(このブラウザに保存)
- 条件を含むURLの共有(APIキーは含まれません)
- Googleマップのナビで開く

## 注意

- 料金はGoogleによる推定です。普通車・ETC利用の想定です。
- Googleマップで開いたときの経路は、このアプリで選んだルートと違うことがあります。
- 検索1回でRoutes APIを2回呼びます。無料枠と料金は、Google Maps Platformの料金表で確認してください。


## 公開構成(Cloudflare Worker経由)

- 画面(`index.html`)はGitHub Pagesで配信します。
- Routes API と Places API は `worker/index.js` のCloudflare Worker(`route-proxy`)経由で呼びます。サーバー用のAPIキーはWorkerのSecret(`GOOGLE_API_KEY`)にだけ置きます。
- 地図の表示に使うキー(`MAPS_BROWSER_KEY`)は、ウェブサイトの制限をかけたキーをWorkerから渡します。
- Workerは、許可したサイトからの呼び出しだけを受け付け、IPごとに1日の回数を制限します(検索60回、入力候補300回、IC検索40回)。
