# 05. Payments — Buyer-Side x402 Payer / Pay.sh / MPP Adapter

最終更新: 2026-06-28 JST

本書はエージェントが有料 API・サービスへ支払う「買い手側 payer」を定める。**M1 は x402 SVM exact のみ**を対象にし、Subly は client（payer）であって facilitator ではない。MPP は x402 と同じ rail と見なさず、後続 adapter とする。署名は [03](03-wallet-and-signing.md)、ポリシーは [04](04-policy-engine.md)、利回り原資/現金化は [06](06-defi-yield.md)。

## 5.1 役割・スコープ

- M1 は標準 **x402 SVM exact** をそのまま使う（売り手に Subly 導入を求めない、[README 決定#5](README.md)）。
- **Subly は純粋な x402 buyer。facilitator を設定・選択しない。** x402 公式上 facilitator は**売り手側**のサービスで、買い手は 402 の `accepts[]` から払える要件を選び、payload を作り、エージェント鍵で**部分署名**して付け直すだけ。検証・settle・送信は売り手側 facilitator が行う。
- **方針: Solana x402 対応 seller へ広く対応する**（特定 facilitator に依存しない）。買い手側の対応要件は「SVM exact scheme を組める・署名できる・x402 v2 の `PAYMENT-RESPONSE`（または legacy `X-PAYMENT-RESPONSE` 相当）から settlement tx を観測してオンチェーン突合できる」こと。**実機確認は x402 を本番導入済みの実在 Solana 売り手で行う**（例: Nansen、[5.2](#52-x402-svm-exact-の前提実体)）。facilitator（PayAI/Coinbase CDP 等）は売り手側の都合で、買い手は依存しない。settlement tx が観測できない seller は M1 の会計確定対象外。
- **決済ターゲット優先順**: ①標準 Solana x402（任意の売り手/facilitator）＝M1 → ②**Pay.sh**（Solana x402 ゲートウェイ。x402 buyer 経路に内包、[5.10](#510-paysh-と-mpp後続-rail)）→ ③**Stripe MPP**（別 rail の後続 `PaymentAdapter`、Pay.sh より後）→ ④`subly-yield-exact`（premium・売り手側 SDK 経路、[01](01-product-overview.md)）。
- 決済 rail も [02 §2.8](02-architecture.md) の PaymentAdapter として足す（rail を増やしても共通検証原則は不変）。

Non-goals（本書）: Subly facilitator/seller SDK の主導線化、Payer Pool（[01 §1.7](01-product-overview.md)）。

## 5.2 x402 SVM exact の前提（実体）

x402 SVM exact scheme（参考: coinbase/x402 specs）の役割分担:

- **Client（買い手＝Subly/エージェント）**: resource server のウォレット宛に指定額の SPL token（USDC）transfer を含む tx を組み立て、自分のウォレットで署名 → **部分署名 tx** になる。
- **Facilitator（売り手側・任意だが推奨）**: client の payment payload を **verify** し、ブロックチェーンへ **settle（submit）** し、確認後に resource server へ Payment Execution Response を返す。
- **Fee payer**: requirements の `extra.feePayer` が指定する identity（**通常は facilitator**）。→ **エージェントは SOL 不要（gasless）**。

帰結（[03 §3.7](03-wallet-and-signing.md) と一致）:

- Subly は payment tx を組み立てエージェント鍵で部分署名するだけ。**自ら settle/submit しない**。
- fee 負担も facilitator。Subly sponsor が fee payer になるのは Kamino 操作（`yield_realize`/deposit/withdraw/swap、[06](06-defi-yield.md)）のみ。

外部仕様確認（2026-06-28 時点）:

- x402 SVM exact は SPL token transfer tx を client が署名し、facilitator が verify/settle するモデルで、本書の「buyer-side payer」と整合する。
- **Solana x402 売り手/facilitator へ広く対応するのが方針**。実機確認は **x402 を本番導入済みの実在 Solana 売り手**で行う（例: **Nansen**＝オンチェーン分析 API を x402 で従量課金、USDC on Solana・facilitator は PayAI・gasless・テスト用に無料 settlement 枠あり）。**`settlement_tx_signature` の取得経路（x402 v2 `PAYMENT-RESPONSE`、または legacy `X-PAYMENT-RESPONSE` 相当）とレスポンス形状を Phase 0 で実機確認**し、これが観測できる売り手なら対象にできる。facilitator（PayAI/CDP 等）は売り手側の都合で、**買い手は固定しない**。観測経路が確認できない売り手は当面 M1 対象外。

## 5.3 402 challenge の parse

- HTTP `402 Payment Required` の要件（x402 v2 の `accepts[]`。ボディ/ヘッダの形は rail の仕様に従う）を parse。
- 取得する要件: scheme/network、asset(USDC mint)、amount、payTo、`sellerRequestId`、`extra.feePayer`、（あれば）facilitator endpoint。
- 複数 `accepts[]` から Subly が払える要件（Solana USDC・x402 exact）を選択。Pay.sh/MPP は [5.10](#510-paysh-と-mpp後続-rail)。
- 不正/未対応要件は `unsupported_payment_requirement` で拒否し、エージェントに返す。

## 5.4 支払いフロー

```text
1. エージェントが有料 API を呼ぶ → seller が 402（accepts[] に x402 exact）
2. Subly client が 402 を parse・要件選択（5.3）
3. POST /payments/prepare:
   - Layer B ポリシー（[04 §4.6]）: Grant・ローリング上限・velocity・動的 allowlist
   - 利回り内判定（[04 §4.5]）→ 経路確定
   - ローリング上限を `audit_log` から再集計して評価、元本保護不変条件をライブ position で評価（事前 reservation なし、[04 §4.7](04-policy-engine.md) / [06 §6.5](06-defi-yield.md) / [09 §9.1](09-data-model.md)）
   - **利回り払いなら先に `yield_realize` を submit・確認**（Kamino withdraw → エージェント自身の USDC ATA、[06 §6.6]）。
     payment の source USDC はこの現金化で揃うため、**realize 確認後**に次へ進む（直接払いなら省略）
   - canonical payment tx 組み立て（USDC transfer: source=エージェント ATA → payTo の seller ATA、
     feePayer=要件の facilitator）
   - SignedActionIntent と requestBindingHash・preparedMessageHash を保存（5.8 / [03 §3.4]）
4. AgentWalletSigner.signIntent: Layer A（intent 一致・per-tx 上限・asset・命令種別・
   feePayer 想定一致・expiry）→ 通れば ed25519 部分署名（[03 §3.3]）
5. Subly client が x402 v2 の `PAYMENT-SIGNATURE`（legacy seller は `X-PAYMENT` adapter）を付けて seller へ retry
6. seller の facilitator が verify → settle（facilitator が fee payer で submit・確認）
7. settle 成功後に seller が保護 API レスポンスを返す（settle-before-deliver）
8. Subly は on-chain で settlement を確認し、`audit_log` に確定計上（ローリング集計の投影に反映）/監査記録（[07]）
```

両層いずれかが拒否したら署名・支払いをしない（[04 §4.10](04-policy-engine.md)）。

## 5.5 settle-before-deliver と検証の所在

- **配信は settle 後**: resource server は facilitator の settle 成功後にのみ保護リソースを返す。これは x402 の前提で、Subly はそれに依存する。
- **検証の所在**: verify/settle は売り手側 facilitator が行う。Subly は (a) 署名前に自前の intent/ポリシー検証（[03][04]）、(b) 支払い後に on-chain の transfer を確認して会計を確定する。**売り手のレスポンスだけを信用せず、on-chain 事実で消費を確定**する。
- Subly が facilitator を兼ねないため、「支払ったのに配信されない」リスクは x402/facilitator 側の挙動に依存する。低信頼 seller には per-payment 上限と allowlist（[04](04-policy-engine.md)）でエクスポージャを限定する。

### settlement 観測契約（M1 必須）

Subly が payment を submit しないため、会計確定には facilitator settlement を観測する契約が必要。

M1 は次の順序に固定する。

1. SDK が seller へ x402 v2 の `PAYMENT-SIGNATURE` を直接 retry する（legacy seller は `X-PAYMENT` adapter、backend proxy は後続）。
2. seller/facilitator response の `PAYMENT-RESPONSE`（または legacy `X-PAYMENT-RESPONSE`）から `settlement_tx_signature`（または同等の transaction id）を SDK が取得する。
3. SDK は `POST /v1/intents/{intent_id}/settlement` で `settlement_tx_signature` と seller response meta を Subly backend に報告する。
4. backend は on-chain で次を確認してから `settled` にする:
   - tx が final/confirmed 相当まで到達している。
   - tx message または token balance delta が保存済み `prepared_message_hash` / payment detail と一致する。
   - USDC mint、source ATA、seller ATA、amount、fee payer が intent と一致する。
5. `settlement_tx_signature` が得られない場合は `settlement_unconfirmed` として reconcile queue に入れ、intent は working state のまま期限切れまで pending にする（`audit_log` に確定計上しない＝ローリング集計にも乗らない）。seller response だけで消費確定しない。

controlled seller では、settlement response に `intent_id` / `request_binding_hash` / `settlement_tx_signature` を含める。外部 seller でこの形が取れない場合は、M1 対象外または allowlist で露出額を制限する。

## 5.6 利回り払いの統合

利回り内判定（[04 §4.5](04-policy-engine.md)）が「利回りで払える」なら、支払い tx の**前段**に現金化を挟む:

```text
yield_realize（Subly submit, fee payer=Subly sponsor）: Kamino withdraw → エージェント自身の USDC ATA
  -> realize が confirm して USDC が ATA に揃ってから
  -> 現金化した USDC を source に、標準 x402 payment（facilitator submit）
```

- **順序が必須**: payment の source USDC は realize で揃うため、**realize 確認後に payment を組み立て・署名・送信**する（[5.4](#54-支払いフロー) step 3）。realize 未確認のまま payment を送らない。
- 2tx は非アトミック。中間障害（realize 成功・payment 失敗）の扱いは [06 §6.6](06-defi-yield.md)（USDC は自分の ATA に残る＝喪失なし、次回優先消費）。
- 利回りで足りない/即時流動性不足は realize せず fallback（principal/承認/reject、[04 §4.5](04-policy-engine.md)）。
- 通常残高で払える場合は yield_realize 不要で直接 x402。

## 5.7 冪等性・リトライ・二重払い防止

- **Subly 内 idempotency**: `paymentId`（Subly 採番）で prepare を冪等化。
- **二重払いの本質的リスク（買い手側特有）**: Subly は submit しない（facilitator が submit）ため、**Subly は最初の payment tx が facilitator により broadcast されたか確実には知れない**。ここで別 blockhash の新しい payment tx を作って再送すると、**2つの有効 tx が両方 land して二重払い**になり得る。
- **対策**: 同一 `(seller, sellerRequestId, requestBindingHash)` に対しては、
  - retry では**新しい tx を作らず、短期・暗号化保存した署名済み payload（`signed_payload_encrypted`）を復号してそのまま再送**する。facilitator は同一 tx 署名で重複排除する。
  - **新しい署名済み payment を作るのは、先行 tx が「確実に land 不能」になった時のみ**＝その recentBlockhash が失効し（`lastValidBlockHeight` 超過）、かつ on-chain で当該 settlement が未着、と確認できた場合に限る。それ以外で別 tx を作らない。
- `sent` 以降に seller retry が失敗しても、blockhash 失効までは `signed_payload_encrypted` から同一 payload を再送する。再 prepare / 再署名しない。
- `failed` に落とせるのは「保存済み signed payload の blockhash が失効し、かつ settlement tx が未観測」と確認できた場合のみ。facilitator の HTTP timeout だけで失敗扱いにしない。
- **payload 保護**: 署名済み payment payload は、そのまま seller/facilitator へ提出できる bearer なので、DB では KMS 等で暗号化し、blockhash 失効または intent expiry の早い方までの短期 TTL に限って保持する。アプリログ・監査 payload へは出さず、読み取り権限を settlement/retry worker に限定し、失効後は削除する。
- **yield_realize の冪等性**: `payment_intent_id` 紐付け（[06 §6.6](06-defi-yield.md)）で同一決済に二重現金化しない。
- **消費確定は on-chain settle 確認時**（[5.5](#55-settle-before-deliver-と検証の所在)）。retry 中の二重計上を避ける。

## 5.8 requestBindingHash とリプレイ防止

[03 §3.4](03-wallet-and-signing.md) の `requestBindingHash` を、買い手側でも署名 intent に必須とする。

- 構成: `sellerRequestId` ＋ HTTP method ＋ canonical URL ＋ requestBodyHash ＋ amount ＋ asset ＋ payTo ＋ sellerUsdcAta。
- 目的: ある請求/リクエストに対する署名済み支払いが、別のリクエスト・宛先・金額に**転用されない**こと。
- Layer A 署名器はこの binding と tx の一致を検証してから署名する（盲目署名拒否）。
- `sellerRequestId` は seller の 402 が与える請求一意キー。Subly の `paymentId`（settlement 冪等キー）とは別物。

## 5.9 fee payer モデル

- **標準**: 要件の `extra.feePayer` ＝ facilitator。エージェントは部分署名のみ・SOL 不要。Layer A は feePayer が要件指定値と一致し token authority を兼ねないことを検証（[03 §3.11](03-wallet-and-signing.md)）。
- **エッジ（要件が client を fee payer に指定）**: 一部 x402 構成は client を fee payer に求め得る。その場合エージェントに SOL が要る、または Subly sponsor を fee payer にできるかは facilitator 仕様次第（Subly は submit しないため、sponsor 署名を payload に載せられるかは facilitator に依存）。標準（facilitator fee payer）の seller を優先し、client-fee-payer は [5.14](#514-未解決事項) で扱う。

## 5.10 Pay.sh と MPP（後続 rail）

決済ターゲットを増やす順は **Pay.sh（x402）→ Stripe MPP**。いずれも [02 §2.8](02-architecture.md) の PaymentAdapter として足し、本書の共通検証原則（盲目署名禁止・intent 一致・ポリシー充足・feePayer 想定一致・二重払い防止）は rail を問わず維持する。

### 5.10.1 Pay.sh（優先・x402 経路に内包）

Pay.sh は **Solana Foundation × Google Cloud の Solana 向けエージェント決済ゲートウェイ**（2026-05 ローンチ、OSS `solana-foundation/pay`）。前段に Google Cloud（BigQuery/Gemini/Cloud Run 等）＋カタログ多数の有料 API を置き、**x402 と MPP**で account-less 決済を仲介する。

- **Subly 視点では売り手側ゲートウェイ**。Pay.sh 前段の有料 API は x402 の 402 を返すので、**Subly の買い手 x402 経路でそのまま払える**（新 rail ではなく x402 に内包）。よって [5.1–5.9](#51-役割スコープ) の SVM exact 対応がそのまま効く。
- **追加で要るのは Pay.sh 固有の差分のみ**: (1) Pay.sh の `accepts[]`/feePayer・gateway 認証の形に parse を合わせる、(2) Pay.sh サービスカタログ（discovery）を SDK/コンソールに統合、(3) settlement tx 観測経路の実機確認。
- **MPP より優先**: Solana ネイティブ・Solana Foundation 公式で Subly の Solana×日本の方針と整合。Pay.sh は MPP も話すが、**Subly は x402 経路だけで Pay.sh を使える**（MPP は不要）。

### 5.10.2 Stripe MPP アダプタ（Pay.sh の後）

Stripe MPP（Machine Payments Protocol）は x402 に似た買い手主導体験だが、**支払い credential・network・settlement rail が x402 と同一でない**（参考 `docs/subly/buyer-side-yield-payment-strategy.md`）。

- まず **Solana USDC 互換の範囲**に絞る。Base/Tempo/card/SPT/fiat settlement は別 rail として別途。
- 署名・提出・fee 負担の担い手が x402 と異なり得るため、`PaymentAdapter` 抽象（402-like challenge parse → 要件正規化 → intent 生成 → 署名 → rail 固有の提出）で吸収する。
- 優先度は x402（Pay.sh 含む）の次（[01 §1.7](01-product-overview.md) と整合、M1 は x402 から）。

## 5.11 データモデル（最小）

```text
payment_intents:
  payment_id, wallet, agent_id, grant_id,
  rail(x402|mpp), seller_request_id,
  http_method, canonical_resource_url, request_body_hash, request_binding_hash,
  asset_mint, amount_raw_usdc, pay_to, seller_usdc_ata,
  source_usdc_ata, fee_payer_expected,
  route(direct|yield_realize_then_pay), yield_realize_id,
  prepared_message_hash, policy_context_hash,
  signed_payload_encrypted, signed_payload_expires_at,
  recent_blockhash, last_valid_block_height,
  -- reservation 列は持たない（事前 reservation 廃止、[09 §9.1/§9.7]）。これは working state
  status(prepared|signed|sent|settled|failed|expired),
  -- sent=PAYMENT-SIGNATURE 送信済み settle 待ち。settled=応答＋on-chain で確認。
  -- facilitator の submit 自体は Subly 非観測（broadcast を制御しない）
  settlement_tx_signature, facilitator_response_json, reconcile_status,
  terminal_at, created_at, expires_at
```

`signed_payload_encrypted` は retry 時に再構築せず再送するために短期保存（[5.7](#57-冪等性リトライ二重払い防止)）。`recent_blockhash` / `last_valid_block_height` も保存し、先行 tx の「land 不能」判定（[5.7](#57-冪等性リトライ二重払い防止)）に使う。

> 本テーブルは [03 §3.4](03-wallet-and-signing.md) の payment intent・[06](06-defi-yield.md) の会計テーブルと項目が重なる。最終的な統合スキーマは [09-data-model.md](09-data-model.md) で正規化する。

## 5.12 エラー

```text
unsupported_payment_requirement  払える要件が accepts[] に無い
payment_prepare_rejected         ポリシー/予算で prepare 拒否（理由は [04 §4.10] に委譲）
signer_rejected                  Layer A 署名拒否（intent/feePayer/上限）
facilitator_verify_failed        facilitator が verify 失敗
facilitator_settle_failed        settle 失敗（未配信）
settlement_unconfirmed           on-chain 確認が取れない（要再確認・手動 reconcile）
delivery_without_settlement      settle 未確認で配信主張（seller 応答を信用しない、要 reconcile）
client_fee_payer_unsupported     要件が client fee payer を要求（[5.9 エッジ]）
```

`facilitator_settle_failed` 等で**未 settle なら消費を確定しない**（`audit_log` に計上せず＝ローリング集計に乗らない、[06](06-defi-yield.md) / [09 §9.7](09-data-model.md)）。

## 5.13 非カストディ整合

- payment の source は**エージェント自身の USDC ATA**、宛先は seller。Subly は資金経路に入らない。
- payTo が**エージェント自身であってはならない**（自己宛て payment 不正、[06 §6.13](06-defi-yield.md) と対）。
- Subly は鍵を持たず（[03](03-wallet-and-signing.md)）、payment は AgentWalletSigner 部分署名が必須。Subly は payment を submit しない。
- Payer Pool・立替はしない。

## 5.14 未解決事項

M1 で実装を止めるのは #4 の実機確認のみ。#2/#3 は M1 では明示的に拒否/後続化する。

1. **facilitator 信頼と未配信リスク**: settle 後配信が守られない seller への対処（評判・allowlist・上限・dispute）。Subly は facilitator でないため契約/運用での担保が必要。
2. **client-fee-payer 要件**: facilitator でなく client を fee payer に求める x402 構成への対応可否（[5.9](#59-fee-payer-モデル)）。M1 は対象外。`client_fee_payer_unsupported` で拒否する。
3. **Pay.sh / MPP rail 詳細**: Pay.sh は x402 経路に内包（[5.10.1](#5101-paysh優先x402-経路に内包)。固有差分＝accepts/認証 parse・カタログ統合・settlement 観測）。Stripe MPP は credential/network/settlement の具体と `PaymentAdapter` 実装（[5.10.2](#5102-stripe-mpp-アダプタpaysh-の後)）。いずれも M1 対象外。
4. **対応 facilitator/売り手**: **方針＝Solana x402 対応 seller へ広く対応**（買い手は facilitator を固定しない）。ただし M1 で会計確定できるのは settlement tx を観測できる seller に限る。実機確認は **x402 本番導入済みの実在 Solana 売り手**で行う（例: **Nansen**＝USDC on Solana・facilitator PayAI・gasless・無料 settlement 枠）。client 部分署名 → facilitator が `extra.feePayer` として最終署名・submit（gasless）という本書（[5.2](#52-x402-svm-exact-の前提実体)/[5.9](#59-fee-payer-モデル)）と同一モデルを、実売り手の 402 で確認する。確認項目は Solana exact の `accepts[]` 形状・x402 v2 `PAYMENT-RESPONSE`（または legacy `X-PAYMENT-RESPONSE`）からの `settlement_tx_signature` 取得経路。Pay.sh 前段サービスも同様に確認して対象化する。
