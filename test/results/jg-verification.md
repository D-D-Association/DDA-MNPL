# 宣言JG集計データの検証記録

対象は [jg-expectation.json](jg-expectation.json)。[宣言JGの比較](../../docs/DDA-MNPL_JG.md)に掲載した全11地点の根拠データである。

## 出典と実行条件

- 元データ：`C:\workspace\DDA-MNPL_Local\spec\DDA-MNPL_JG_ExpectedValue.json`
- 元解析：`C:\workspace\DDA-MNPL_Local\src\analyze-jg.js`
- 元解析の検証：同ディレクトリの `analyze-jg.test.js`
- 依存する旧ゲームエンジン：同ディレクトリの `engine.js`
- 確認日：2026年12月5日
- 実行環境：Windows、Node.js v24.12.0
- モデル：`one-dice-phase-v2`
- 疑似乱数：Mulberry32、基準シード20261129
- 試行数：各地点1,000,000回、計11,000,000回

元解析は旧ゲームエンジンから盤面とカードの定義を読み込むCommonJSスクリプトであり、単独では動作しない。このリポジトリには集計JSONをそのまま保存し、現行ゲームとは別の旧エンジンは同梱していない。試行を再生成する場合は上記の元解析環境が必要となる。

## 確認結果

1. 元解析の `analyze({ trials: 1000000, seed: 20261129 })` を実行し、保存済みJSONと全フィールドが完全一致することを `assert.deepEqual` で確認した。
2. `node src/analyze-jg.test.js` が成功した。固定経路、1,100組の宣言あり／なしのエンジン再生、シード再現性、確率の総和、モンテカルロと全分岐列挙の整合を検証している。
3. 本文の比較表11行をJSONの丸め値と照合した。開始マス名は現行 `src/core/catalog-data.json` とも一致した。
4. 各行について、成立回数の合計が試行数と一致し、平均成立回数から通常JG・宣言JG・両者の差額を再計算できることを確認した。
5. シミュレーションと全分岐列挙のいずれでも、対象11地点の差額はすべてマイナス、差が最も小さい地点は7マス手前である。
6. 現行エンジンのJG・ゾロ目・GO収入・宣言料の支払先に関係する4テストも成功した。

元解析の実行コマンド（作業ディレクトリ `C:\workspace\DDA-MNPL_Local`）：

```powershell
node src/analyze-jg.js --trials 1000000 --seed 20261129
node src/analyze-jg.test.js
```

現行エンジンの確認コマンド（作業ディレクトリ `C:\workspace\DDA-MNPL\test`）：

```powershell
node --test --test-name-pattern='declared JG|triple doubles|R06 dice GO' game.test.ts rule-boundaries.test.ts
```

## ファイルの識別情報

SHA-256：

| ファイル | SHA-256 |
| --- | --- |
| `jg-expectation.json` | `2A519E58473353BADD55DC9C7215A585F3BF7B136ADBAFFCAC6C4E2753D35F8E` |
| 元 `analyze-jg.js` | `FEFB15E13AA153F8D5BF93FD27FF1212877DE178C4EB1F059B3997DEFAB3EA65` |
| 元 `analyze-jg.test.js` | `C4C8DC031682345F3625E5E3FB4287A037064E9C58F884FC07684B93EEA543D0` |
| 元 `engine.js` | `923FED231532D6CBB511FD73B8CDF3C8911B33114D16B224F9D2555F129DB275` |
