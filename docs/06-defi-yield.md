# 06. DeFi & Yield Budget

最終更新: 2026-06-28 JST

本書は Kamino 連携（deposit/withdraw/swap）と利回り予算（yield budget）会計を定める。ポリシーの利回り内判定（[04 §4.5](04-policy-engine.md)）と署名 intent（[03 §3.4](03-wallet-and-signing.md)）が参照する数値の正本。旧 `docs/subly/technical-design.md` は Kamino 実測・raw 単位変換・simulation 手法の参考であり、M1/M2 の実装方針としては本書が優先する。

## 6.1 役割・スコープ

> **初期スコープの DeFi は Kamino のみ。** ただし「これ以上増やせない」設計にはしない。DeFi Orchestrator を adapter ベースにして、将来 capability を足すときに作り直しが要らないようにする（拡張作法は [6.17](#617-defi-adapter-の拡張kamino-は最初の一つ) と [02 §2.8](02-architecture.md)）。Jupiter swap・他 lending・他 vault 等は**実装予定ではなく将来の拡張例**。本書の会計・不変条件・非カストディ原則は adapter 横断で共通とする。

- エージェントが USDC を Kamino vault に預け、運用する。
- **spendable yield（使える利回り）** を現在の position から計算し、利回り払い（[04 §4.5](04-policy-engine.md)）の原資にする。
- 利回り払いは買い手側で「**利回りをユーザー自身の USDC ATA へ現金化（`yield_realize`）→ 標準 x402 で払う**」の2段（[01 §1.4](01-product-overview.md) / [05](05-payments-x402-mpp.md)）。**Subly 側に USDC をプールしない（非カストディ維持、[6.14](#614-非カストディ整合)）**。
- 元本（principal）は保護対象。Subly 経由の利回り払いは principal を下回る redeem を作らない。
- **M1 には入れない**。M1 は通常 USDC 残高からの x402 direct payment で非カストディ自律決済を成立させる。Kamino/yield は M2 の差別化機能であり、対象 vault の実測が終わるまで mainnet 自律 payment には接続しない。

Non-goals: Subly 独自 vault/program の新規作成、claimable token 化、Payer Pool/立替（[01 §1.7](01-product-overview.md)）。

## 6.2 Kamino 連携の前提

- depositor は USDC を入れ、vault share（kToken）を受け取る。
- **利回りは share 数の増加ではなく exchange rate の上昇**として反映。`position_value = total_user_shares * exchange_rate`。
- `total_user_shares = staked_shares + unstaked_shares`（vault farm があるため share ATA だけ見ない）。
- withdraw は unallocated buffer ＋ reserve 流動性で足りれば即時。不足分は withdrawal queue に入り得る。
- **API 決済の現金化は即時性が要るので queue は使わない**（[6.7](#67-流動性ゲート)）。
- payment-critical な現在値は SDK/on-chain state ＋ simulation を正、Kamino public API は P&L/コスト基準/履歴/監視に使う（[6.9](#69-position-sync)）。
- 対象 vault は設定で持つ（環境別）。即時流動性確保のため、curator 運用 vault または十分な unallocated buffer を持つ vault を前提にする。

M2 着手前の実測ゲート:

- 採用 vault ごとに exchange rate、withdrawal penalty、即時 redeem capacity、queue 発生条件を mainnet read/simulation で確認する。
- `required_withdraw_raw_usdc` は seller amount ではなく penalty を含む gross で見積もる。
- `safety_buffer_raw_usdc` の初期値を vault ごとに設定し、値が未設定なら `yield_realize` を作らない。
- 即時 redeem capacity が expected payment size を下回る vault は payment 原資に使わず、`observed_only` または deposit/withdraw 表示に限定する。

## 6.3 予算会計（raw integer）

すべて raw integer（USDC=6 decimals、share/rate も raw）。`number` を金額・share・rate に使わない。

```text
position_value_raw_usdc =
  floor(total_user_shares_raw * exchange_rate_scaled / RATE_SCALE)

gross_yield_raw_usdc =
  max(0, position_value_raw_usdc - principal_basis_raw_usdc)

spendable_yield_raw_usdc =
  max(0,
      gross_yield_raw_usdc
      - in_flight_realize_raw_usdc        -- 同一 wallet の未終端 realize（working state、永続 reservation ではない）
      - fee_debt_raw_usdc
      - safety_buffer_raw_usdc)

shares_to_redeem_raw =
  ceil(required_withdraw_raw_usdc * RATE_SCALE / exchange_rate_scaled)
```

丸め:

- **予算を増やす方向の値は切り捨て**（position_value、spendable_yield）。
- **コスト・burn share・fee・safety reserve を増やす方向は切り上げ**（shares_to_redeem、fee_debt）。

`safety_buffer` は rate 変動・penalty・誤差の保険。`fee_debt` は Subly が submit する Kamino 操作の SOL 手数料を USDC 換算した未収（[6.5](#65-支払い不変条件元本保護)）。

## 6.4 principal_basis の決め方

`principal_basis_raw_usdc` は現在の Kamino position に対する保護下限。優先順:

1. Kamino P&L/コスト基準 API（`(wallet, vault)`）を raw USDC 正規化。
2. Kamino tx/P&L 履歴から残存 position のコスト基準を算出。
3. Subly 確認済みの deposit/payment/withdraw receipt。
4. 保守的初期化: `principal_basis = current_position_value`。

ルール:

- 信頼できる現在データからの **引き上げ/確認は可**。古い/部分的な履歴で既存 principal を yield に誤分類して **引き下げてはならない**。
- データ欠落/陳腐/不整合、または移動を分類できない場合は **保守的リセット**:

```text
未提出の prepared intent（working state）を失効
未終端の in-flight realize を中止
現在 shares と exchange rate を再取得
principal_basis = current_position_value
status = active（リセット記録後）
```

- 提出済み payment/realize は terminal まで wallet をロックしてからリセット。

## 6.5 支払い不変条件（元本保護）

利回り払い（`yield_realize`）を作る時、現金化後も principal を割らないことを保証する。**事前 reservation テーブルは使わず**（[09 §9.1/§9.7](09-data-model.md)）、prepare 時に**チェーンのライブ position ＋ audit_log の投影**から不変条件を評価する。

```text
post_position_value_raw_usdc
  - in_flight_realize_raw_usdc          -- 同一 wallet の未終端 realize（working state から）
  - current_estimated_fee_debt_raw_usdc
  - fee_debt_raw_usdc
  >= principal_basis_raw_usdc + safety_buffer_raw_usdc
```

- `post_position_value` は当該 withdraw を反映後の値。`in_flight_realize` は当該 realize を除く同一 wallet の未終端 realize（永続 reservation ではなく一時的 working state、[09 §9.1](09-data-model.md)）。
- **fee_debt は Subly が submit する操作のみ**（`yield_realize` / `deposit` / `withdraw` / `swap`）。x402 payment 本体は facilitator が fee payer なので Subly の fee_debt は生じない（[03 §3.7](03-wallet-and-signing.md)）。
- **同時実行ぶんの元本保護**: `yield_realize` は Subly が submit するため、**同一 wallet の realize を submit 時に直列化**（運用ロック。鍵を持たないので非カストディは保つ）し、逐次的に上の不変条件を再評価する。これにより同時 realize で principal を割る経路を塞ぐ。`safety_buffer` は rate 変動・penalty・残差の保険として併用（[6.3](#63-予算会計raw-integer)）。
- 不変条件評価と terminal 状態反映は idempotent（[6.11](#611-並行性)）。

## 6.6 yield_realize（利回り払いの現金化）

利回り内判定（[04 §4.5](04-policy-engine.md)）で「利回りで払える」と確定したら、必要額を現金化する。

```text
入力: required_seller_amount + 見込み手数料・penalty
1. shares_to_redeem_raw を算出（6.3、penalty/誤差は切り上げ）
2. 支払い不変条件（6.5）と流動性ゲート（6.7）を確認
3. yield_realize intent を生成（[03 §3.4]）:
     vault, shareMint, maxSharesToRedeem,
     destinationUsdcAta = エージェント自身の ATA（必須）,
     requiredWithdrawRawUsdc
4. AgentWalletSigner で署名 → Subly が submit（fee payer = Subly sponsor）
5. 現金化した USDC で標準 x402 支払い（[05]）
```

- **destination は必ずエージェント自身の USDC ATA**。Subly のアカウントへ出さない（プール禁止＝非カストディ、[6.14](#614-非カストディ整合)）。
- redeem 出力が seller 額をちょうど満たすよう net-exact を狙い、余剰 dust は自分の ATA に残す。
- 利回りで足りない/即時流動性不足なら realize せず、[04 §4.5](04-policy-engine.md) の fallback（principal/承認/reject）へ。

**非アトミック性の扱い（重要）**: 旧 `subly-yield-exact` の「redeem＋seller transfer を1tx」と違い、買い手側は **realize（Subly submit）→ x402 payment（facilitator submit）の2tx** で、間にユーザー自身の ATA に USDC が滞留する。中間障害の扱い:

- **realize 成功・payment 失敗**: 現金化した USDC はユーザー自身の ATA に残る（**資金喪失ではない**＝自分の資金）。payment は terminal 不成立なので `audit_log` に支払い確定は記録されず、ローリング集計（[04 §4.7](04-policy-engine.md)）にも計上されない。principal_basis は実 withdraw を反映して更新（[6.4](#64-principal_basis-の決め方)）。次回決済はこの滞留 USDC を優先消費でき、二重 realize を避ける。
- **realize 失敗**: 現金化なし。fallback または再試行。
- realize の冪等性は `payment_intent_id` 紐付け（[6.12](#612-データモデル最小)）と滞留 USDC の優先消費で担保し、同一決済に二重 realize しない。

## 6.7 流動性ゲート

Kamino の withdraw 充足元は (1) unallocated、(2) 標準 allocation の available、(3) withdrawal queue。**現金化は (1)(2) のみ**。queue になる場合:

```text
budget_illiquid を返す
seller アクセスを与えない
Subly treasury からの立替はしない（Non-goal）
queue 見込みの tx を submit しない（instant_only）
```

`prepare` 時に両方を確認:

```text
spendable_yield_raw_usdc >= required_withdraw_raw_usdc + estimated_fee_debt
instant_redeem_capacity_raw_usdc >= required_withdraw_raw_usdc
```

`required_withdraw` は vault の withdrawal penalty を含む gross。`spendable_yield` は既に safety_buffer を引いているので二重に引かない。

## 6.8 deposit / withdraw / swap

[03 §3.4](03-wallet-and-signing.md) の共通 intent に加え、各操作の固有フィールドと会計。いずれも **Subly が submit（fee payer = Subly sponsor）**、署名は AgentWalletSigner。

### deposit

```text
intent: vault, shareMint, sourceUsdcAta(エージェント), amountRawUsdc
会計: 確認済み on-chain delta（実 USDC 入金・mint shares）で principal_basis を引き上げ。
      deposit は spendable yield ではない（[6.9] と整合）。
```

### normal withdraw（元本を含む引き出し）

```text
intent: vault, shareMint, destinationUsdcAta(エージェント自身), requested/max shares, instant_only
ルール: 宛先はエージェントの通常 USDC ATA。queue は withdraw_illiquid で拒否。
        未提出 payment/realize 予約を失効してから準備。
        確認後 principal_basis を正確更新 or 保守的リセット（[6.4]）。
```

`yield_realize` と `normal withdraw` は別フロー。前者は決済現金化（destination は決済原資の ATA）、後者はユーザーが任意に資金を戻す操作。

### swap（Jupiter 等、自ウォレット内）

```text
intent: inputMint, outputMint, amountIn(raw), minAmountOut(raw・slippage 下限),
        ownerAta（自分）
会計: 自ウォレット内の資産変換（ウォレットの liquid 残高が変わる操作）。
      第三者への outflow ではないのでローリング上限に計上しない（[04 §4.7]）。
      Kamino vault position の外なので principal_basis は変えない
      （swap 結果を deposit する場合に初めて [6.8 deposit] の delta 会計が効く）。
ルール: minAmountOut で slippage を縛り、署名器が intent と一致を検証。
```

## 6.9 position sync

同じ wallet が Kamino UI から deposit/withdraw した場合も同期する。

- Subly deposit: 確認済み delta で principal_basis 引き上げ。
- Kamino UI deposit（同一 wallet）: `totalShares` と P&L/コスト基準を同期。**deposit 時点では yield ではない**。share 増加分は `ledger_basis + value_of_new_shares`（切り上げ）で floor し、外部元本を yield に誤分類しない。信頼できる P&L があれば既発生 yield のみ spendable に含める。
- Kamino UI withdraw / 外部 share 移動: 正確分類で basis 更新、曖昧なら `needs_baseline_reset` で新規決済をブロック。
- approved signer の無い別 wallet position は `observed_only`（自律支払いに使わない）。

データ取り扱い: vault `state.*` は raw atomic strings、user position/P&L は decimal strings を raw 変換。adapter に `sourceEndpoint/fieldPath/observedAt|Slot/rawValue/unitKind/normalizedRawUnits` を持たせ、budget code は adapter 済み raw integer のみ読む（Kamino JSON を直接 parse しない）。

## 6.10 ローリング窓の定義（[04 §4.12 #2](04-policy-engine.md) の確定）

- タイムゾーンは **JST 固定**。
- 窓境界: 日＝JST 00:00 起点、週＝JST 月曜 00:00 起点、月＝JST 1 日 00:00 起点。
- **繰越なし**（未使用枠は翌窓に持ち越さない）。
- 計上時刻は決済の **terminal 成功時刻**。事前 reservation は持たず、Layer B は署名判定時に `audit_log` の支払いイベントを窓集計して上限を評価する（[04 §4.7](04-policy-engine.md) / [09 §9.7](09-data-model.md)）。
- 窓集計 `spend_counters` は `audit_log` の投影 cache（正本ではない、[09 §9.7](09-data-model.md)）で `(wallet, window_kind, window_start)` 管理。

## 6.11 並行性

- **Subly が submit する操作**（`yield_realize`/`withdraw`/`deposit`/`swap`/`sync`）は **`(wallet)` 単位で submit 時に直列化**（advisory lock 等の運用ロック。鍵は持たないので非カストディは保つ）。これで同時 realize による元本割れ（[6.5](#65-支払い不変条件元本保護)）と position 投影の競合を塞ぐ。
- **x402 payment**（facilitator submit の自律決済）は事前 reservation を持たない。二重払いガードはユーザー ATA のオンチェーン残高＋facilitator の同一支払い再試行（[09 §9.1](09-data-model.md)）。ローリング上限（[04 §4.7](04-policy-engine.md)）は逐次決済には硬く効き、**同一 wallet の同時 in-flight 決済ぶんだけソフト**（露出は per-tx 上限×同時数に限定、資金喪失なし）。硬い同時上限が要る顧客には wallet 単位の署名直列化を任意オプションで提供。
- 不変条件評価・terminal 状態反映は idempotent。`spend_counters`/`wallet_positions` は audit_log＋チェーンから再構築可能（[09 §9.7](09-data-model.md)）。

## 6.12 データモデル（最小）

> 正本は [09](09-data-model.md)。ここは 06 視点の部分ビュー。**DB の正本は `audit_log` のみ**で、以下のうち `wallet_positions` は **audit_log＋チェーンの投影 cache**、`yield_realizations`/`deposit_intents`/`withdrawal_intents` は in-flight の **working state（非権威・破棄可能）**、`sync_events` は外部移動検知のログ（[09 §9.1](09-data-model.md)）。

```text
wallet_positions:               -- 投影 cache（正本ではない）
  wallet, vault,
  staked_shares_raw, unstaked_shares_raw, total_shares_raw,   -- チェーン直読み
  principal_basis_raw_usdc, principal_basis_source,           -- audit_log＋チェーンから導出
  fee_debt_raw_usdc,
  kamino_position_snapshot_json, kamino_pnl_snapshot_json,
  last_synced_slot, rebuilt_from_seq, version,
  status(active/needs_baseline_reset/observed_only)
  -- reserved_raw_usdc は持たない（事前 reservation 廃止、[09 §9.7]）

yield_realizations:             -- working state（終端後の記録は audit_log）
  realize_id, wallet, vault, payment_intent_id,
  required_withdraw_raw_usdc, shares_to_redeem_raw, max_shares_to_redeem_raw,
  destination_usdc_ata, estimated_fee_debt_raw_usdc,
  principal_basis_before_raw_usdc, post_position_value_raw_usdc,
  status, tx_signature, terminal_at

deposit_intents / withdrawal_intents:   -- working state
  …（[03 §3.4] 準拠。actual delta, principal_basis before/after, status, tx_signature）

sync_events:                    -- 外部（Kamino UI 等）移動の検知ログ
  wallet, vault, event_type, tx_signature, delta_shares_raw,
  delta_principal_raw_usdc, classification, source_endpoint, raw_snapshot_json, slot
```

## 6.13 エラー

```text
insufficient_yield        spendable_yield 不足
budget_illiquid           即時 redeem 不能（queue 行き）
withdraw_illiquid         normal withdraw が queue 行き
needs_baseline_reset      分類不能な share 移動
stale_oracle              rate/価格データが陳腐
position_observed_only    signer 無し position で自律不可
realize_destination_invalid yield_realize の destination がエージェント自身の ATA でない
                          （realize は必ず自分の ATA へ。seller への直接 redeem は不可）
```

> 補足: seller への支払い（[05]）では逆に payTo がエージェント自身であってはならない。realize（自分宛て必須）と payment（自分宛て禁止）でルールが反対である点に注意。

## 6.14 非カストディ整合

- **現金化先は常にエージェント自身の USDC ATA**。Subly のアカウント/プールへ一切出さない。
- Subly は鍵を持たず（[03](03-wallet-and-signing.md)）、Kamino 操作 tx も AgentWalletSigner 署名が必須。Subly sponsor は fee payer のみ。
- これにより「Subly が単独で資金を動かせない」を維持（[01 §1.2](01-product-overview.md) / [03 §3.12 #1](03-wallet-and-signing.md)）。
- Payer Pool・立替・claimable token 化はしない。

## 6.15 未解決事項

すべて M2 gate。M1 の x402 direct payment 実装を止めない。

1. **対象 vault 選定**: curator 運用 vault を Subly が用意するか、ユーザーが選ぶ vault 群を許すか。流動性ポリシー（[6.7](#67-流動性ゲート)）と APY のトレードオフ。
2. **exchange rate / penalty の実値**: 採用 vault の `withdrawalPenalty`・即時流動性容量の実測と net-exact redeem 量の確定（旧 `docs/subly/technical-design.md` の mainnet probe 手法だけを参考にする）。
3. **fee_debt の精算**: Subly sponsor の SOL 手数料を USDC で誰がどう精算するか（pass-through、[01 §1.8](01-product-overview.md)）。
4. **swap 経路**: Jupiter 等の経路選定・slippage 既定値・MEV 配慮。
5. **safety_buffer の値決め**: rate 変動と penalty を吸収する buffer の初期値とチューニング指針。

## 6.16 M2 readiness checklist

M2 で yield payment を有効化する前に、以下をすべて満たす。

1. 採用 vault の mainnet probe が最新で、即時 redeem capacity が expected payment size を継続的に上回る。
2. withdrawal penalty / exchange rate / share decimals の raw integer adapter に golden test がある。
3. `spendable_yield` と post-state principal invariant の property test がある。
4. `yield_realize` 成功・payment 失敗の中間障害で、USDC が agent ATA に残り、payment は audit_log に確定計上されず（ローリング集計に乗らず）、次回 payment が滞留 USDC を優先消費する。
5. `budget_illiquid` は seller access を返さず、treasury 立替も行わない。
6. `safety_buffer_raw_usdc` と `fee_debt_raw_usdc` の設定が plan / vault ごとに存在し、未設定時は fail-closed。

## 6.17 DeFi adapter の拡張（Kamino は最初の一つ）

> 本節は**将来 DeFi を足すときの作法**を定める。初期実装は Kamino のみで、以下の Jupiter swap 等は**実装予定ではなく拡張の手本（将来例）**。

新しい DeFi を足すときの作法。[02 §2.8](02-architecture.md) の3レジストリに沿う。**adapter を1つ登録する作業であって、orchestrator や署名コアの作り直しではない。**

- **DeFi Orchestrator adapter インターフェース**: 各 DeFi は共通契約を実装する。最小:
  - `buildIntent(params) → action_intents ＋ 型別 detail`（[09 §9.5](09-data-model.md)。`action_type` は payment/deposit/withdraw/swap/yield_realize のいずれか、または新設）
  - `accounting(confirmedTx) → principal_basis / position への影響`（raw integer、[6.3](#63-予算会計raw-integer)。第三者 outflow か内部移動かを明示、[04 §4.7](04-policy-engine.md)）
  - `liquidityGate(params)`（即時性が要る現金化は queue を使わない、[6.7](#67-流動性ゲート)）
  - submit 担い手（Subly sponsor が fee payer で submit するか、facilitator か、[3.7](03-wallet-and-signing.md)）
- **会計の一般則**: 第三者 seller への outflow のみローリング上限に計上、自ウォレット内移動（swap・realize・deposit/withdraw）は非計上（[04 §4.7](04-policy-engine.md)）。principal_basis を動かすのは vault への元本出入りのみ。これを各 adapter が宣言する。
- **decoder/policy 側**: adapter が組む tx の program を [03 §3.11.2](03-wallet-and-signing.md) の decoder レジストリへ登録し、制約（min_amount_out・slippage 上限・許可 program・宛先）を policy schema（[04 §4.3](04-policy-engine.md)）に追加。**未登録は default-deny**。
- **将来の拡張例: Jupiter swap**（実装予定ではなく手本。`action_type=swap`、detail は [09 §9.5](09-data-model.md) の `swap_details` を流用）:
  - adapter: Jupiter 経路で `inputMint/outputMint/amountIn/minAmountOut` の swap tx を組む。`owner_ata` は自分。第三者 outflow ではないのでローリング上限に計上しない（[6.8 swap](#68-deposit--withdraw--swap)）。
  - decoder: Jupiter program_id ＋ swap instruction を登録し、`minAmountOut`（slippage 下限）・出力先が自 ATA・想定外 transfer 無しを検証。
  - policy: 許可 program=Jupiter、slippage 上限、対象 mint allowlist を `policy_config` に。
  - テスト: golden（正常 swap）＋ mutation（min_out 改ざん・宛先すり替え・余分 transfer・未知 program）を fail-closed。
- **mainnet gate**: 新 adapter は [03 §3.11.1](03-wallet-and-signing.md)（S1）と同じく decoder/policy/テストが揃うまで mainnet 自律署名に接続しない。
