# 04. Policy Engine

最終更新: 2026-06-28 JST

本書はエージェントの支出ポリシー（委譲の範囲）を定める。ポリシーは backend と署名器/vault の2層（[4.2](#42-二層構成どこで何を評価するか)）で評価され、署名可否を決める。予算/利回り会計の数値は [06](06-defi-yield.md)、監査は [07](07-audit-compliance.md)。

## 4.1 役割

ポリシーエンジンは「**このエージェントが、対話なしで、何にいくらまで、どの条件で支払ってよいか**」を定義・評価する。Delegation Grant（[03 §3.5](03-wallet-and-signing.md)）に紐づき、**backend と署名器/vault の2層**（[4.2](#42-二層構成どこで何を評価するか)）で、各署名の前に評価される。

Solana 前提（[03 §3.2](03-wallet-and-signing.md)）: ベース口座は keypair が全権でオンチェーンの per-tx 上限が無いため、**ポリシーはオフチェーンの署名境界で enforce する**（署名器が違反を拒否）。将来 Squads 等で一部をオンチェーン化できる（[03 §3.10](03-wallet-and-signing.md)）が MVP 外。

## 4.2 二層構成（どこで何を評価するか）

[03 §3.13](03-wallet-and-signing.md) の通り、ポリシーは2層で評価する。**どちらの層で評価できるかは「状態（ローリング集計・現在の利回り）を要するか」で決まる**。

### Layer A: OWS custom executable（vault 側・復号前・ほぼステートレス）

OWS は「鍵を触る前にポリシー評価」を仕様化している。**単一 tx だけで判定できる**制約をここに置き、署名器（vault）レベルで強制する。Subly backend が侵害されても破られない最終防壁。

- structured intent 一致（盲目署名禁止。Solana `raw_hex` decode 結果と `SublyPolicyContext` sidecar を突合、[03 §3.3/§3.4/§3.13](03-wallet-and-signing.md)）
- per-tx 上限（1 決済あたりの USDC 上限）
- asset/mint 制約（USDC のみ 等）
- 命令種別 allowlist（想定外 instruction・追加 token 移動の拒否）
- payTo / seller allowlist（**Grant に埋め込める静的リスト**に限る）
- feePayer 想定値一致（[03 §3.11](03-wallet-and-signing.md)）
- expiry / network

### Layer B: Subly backend Policy Engine（ステートフル）

**過去の履歴や現在の利回りなど状態を要する**制約はここで評価し、tx を組み立てる前／`ows_sign` を呼ぶ前に判定する。

- ローリング上限（日 / 週 / 月の累計支出）
- 利回り内かどうかの条件付き判定（[4.5](#45-条件付きポリシー利回り内決済)）
- 動的 seller allowlist / denylist（外部リストや管理画面更新を反映）
- velocity / 異常検知（短時間の連続支払い等）
- ローリング集計は `audit_log` の投影として署名判定時に再集計（事前 reservation は持たない。二重払いガードは ATA 残高＋facilitator 再試行、[06 §6.11](06-defi-yield.md) / [09 §9.1/§9.7](09-data-model.md)）

> **多層防御の原則**: Layer A と B は独立に評価する。B（backend）を信用して A を省略しない。逆に A だけでは状態系を守れない。両方を通った場合のみ署名する。

## 4.3 ポリシーの種類

| 種類 | 例 | 層 |
|------|----|----|
| per-tx 上限 | 1 決済 ≤ 5 USDC | A |
| ローリング上限 | 日 ≤ 50 / 週 ≤ 200 / 月 ≤ 500 USDC | B |
| seller allowlist（静的） | この payTo 群のみ | A |
| seller allowlist/denylist（動的） | 管理画面で更新される許可/禁止 | B |
| asset 制約 | USDC のみ | A |
| 命令種別制約 | transfer / Kamino withdraw のみ。未知 instruction 拒否 | A |
| 条件付き（利回り内） | 利回り余力で払える時のみ自動、それ以外は要承認 | B |
| velocity / 異常 | 60 秒に N 件超で停止 | B |
| 期限 / 失効 | Grant の有効期限、tx expiry | A(tx) / B(Grant) |
| 操作種別の許可 | payment 可・withdraw 不可 等（action 単位） | A/B |

数値はすべて raw integer（USDC=6 decimals）で扱う（[06](06-defi-yield.md) と統一）。`number` を金額に使わない。

> **拡張: program 別ポリシー schema レジストリ（[02 §2.8](02-architecture.md)）。** 対応 DeFi/操作を増やすたび、`instruction_allowlist` ＋ program 別の制約（許可 program_id・min_amount_out・slippage 上限・宛先制約 等）を **policy schema として登録**する。これは OWS `PolicyContext.policy_config` に渡され、custom executable（Layer A）と backend（Layer B）が読む。**未登録 program/instruction は default-deny**（[03 §3.11.2](03-wallet-and-signing.md) の decoder レジストリと1:1で対応）。新機能追加＝この schema へのエントリ追加であって、評価エンジンの改造ではない。

## 4.4 Delegation Grant とポリシー

Grant（[03 §3.5](03-wallet-and-signing.md)）は「エージェント × ポリシー × 有効期限」の束。

- **発行/変更/失効は SSO/OIDC 認証済み管理者のみ**（[02 §2.2](02-architecture.md)）。
- **保守的デフォルト（必須）**: Grant は最低限 **per-tx 上限を必ず持つ**。上限・seller 制約のいずれも無い「無制限・全許可」Grant は発行できない（API/管理画面でバリデーション）。seller allowlist の設定を強く推奨し、未設定時はローリング上限を必須にする。新規 Grant のデフォルト値は保守的（小さい per-tx/日次上限）から始める。
- 1 エージェントに複数 Grant を持たせない（評価の曖昧さを避け、1 アクティブ Grant を原則とする）。
- Grant は Subly backend では `subly_data_plane_token`＋policy、ローカル OWS vault では OWS local agent token＋policy に分離してマッピングする（[03 §3.13](03-wallet-and-signing.md)）。失効＝backend 側無効化で新規 prepare を即拒否＋オンライン SDK/agent への `ows key revoke` command 配送。
- Grant 変更は即時反映。進行中の Subly submit 操作は [06 §6.11](06-defi-yield.md) のロック規則に従う。

## 4.5 条件付きポリシー（利回り内決済）

Subly 固有の差別化（[01 §1.4](01-product-overview.md)）。M1 には入れず、M2 で「**利回り余力で払えるなら自動で払い、足りなければ通常残高 or 要承認**」を表現する。

評価（Layer B、stateful）:

```text
spendable_yield = 現在の Kamino position から計算（[06]）
if 決済額 + 手数料 <= spendable_yield かつ 即時 redeem 可能:
    -> 利回り払い（yield_realize → 標準 x402、[03 §3.7]）を許可
else:
    Grant の fallback ポリシーに従う:
      - allow_principal: 利回りを超えて支払う（ウォレットの利用可能 USDC、必要なら元本分の Kamino withdraw を含む）
      - require_approval: 人手承認を要求（自律署名しない）
      - reject: 払わない
```

- `spendable_yield` は安全側に丸める（増やす値は切り捨て）。詳細式は [06](06-defi-yield.md)。
- 利回り判定は現在状態依存なので **Layer A には置けない**（vault 側はステートレス）。Layer B で評価し、確定した決済額・経路を intent に落として Layer A の per-tx 上限等で再チェックする。

## 4.6 評価フロー

```text
1. エージェントが支払いを試行（402 受信、[05]）
2. Layer B（backend）:
   - Grant 有効性・action 許可
   - ローリング上限・velocity・動的 allowlist
   - 条件付き（利回り内）判定 → 決済経路を確定（[4.5]）
   - ローリング上限を `audit_log` から再集計して評価（事前 reservation なし、[09 §9.7]）
   - canonical tx 組み立て・intent 生成（[03 §3.4]）
3. Layer A（OWS custom executable, 復号前）:
   - intent 一致・per-tx 上限・asset・命令種別・静的 allowlist・feePayer・expiry
   - 通れば復号し ed25519 署名、違反なら拒否
4. 署名済み tx を [03 §3.7] のフローへ
5. 終局状態を `audit_log` に追記（ローリング集計の投影を更新）、監査記録（[07]）
```

両層いずれかが拒否したら署名しない。拒否理由はエラーコード（[4.10](#410-エラーと失敗モード)）で返し監査に残す。

## 4.7 会計・上限の整合

- **上限が数えるのは「第三者への seller 支払い（outflow）」のみ。** `yield_realize`（自分の ATA への Kamino withdraw）・`deposit`・自ウォレット内 `swap` などの**内部移動は支出として計上しない**（自分の資金の移動であって第三者への支出ではない）。利回り払いで `yield_realize` → 標準 x402 と2段になっても、上限に効くのは x402 の seller 支払い額のみ。これを取り違えると二重計上・過小枠になる。per-tx 上限も seller 支払い額（`payment` action の amount）に適用し、`yield_realize` の withdraw 額には適用しない（withdraw は `maxSharesToRedeem`/必要額で別途縛る、[03 §3.4](03-wallet-and-signing.md)）。
- **ローリング上限は `audit_log` の投影で評価する（事前 reservation を持たない、[09 §9.1/§9.7](09-data-model.md)）。** 署名判定時に当該 wallet・窓の支払いイベントを `audit_log` から集計し上限と比較する。逐次決済には硬く効き、**同一 wallet の同時 in-flight 決済ぶんだけソフト**（露出は per-tx 上限×同時数、資金喪失なし）。二重払いの最終ガードは ATA 残高＋facilitator 再試行（[06 §6.11](06-defi-yield.md)）。硬い同時上限が要る顧客には wallet 単位の署名直列化を任意オプションで提供。
- **idempotency**: 同一 intentId/paymentId の再試行は上限を二重計上しない（terminal 成功のみ audit_log に計上、[03 §3.7], [05]）。
- **計上**: 決済が terminal 成功した時点で `audit_log` に確定計上され、ローリング集計の投影に反映される。失敗/失効は計上しない（解放処理は不要）。
- ローリング窓の境界（日/週/月）は会計タイムゾーン（JST）と窓定義を [06](06-defi-yield.md) で固定する。

## 4.8 並行性

- ローリング上限は署名判定時に `audit_log` から再集計する（投影 cache を使う場合も `rebuilt_from_seq` から再構築可能、[09 §9.7](09-data-model.md)）。Subly submit 操作の `(wallet)` 直列化は [06 §6.11](06-defi-yield.md)。
- terminal 状態の audit_log 追記と投影更新は idempotent。
- Layer A は単一 tx 判定なので状態競合を持たないが、per-tx 上限などの**閾値定義は `signing_policies.version`（policy 版）**に紐付け、評価時点の policy を一意に参照する。
- **Layer A ポリシーの伝播**: ローカル signer では Layer A ポリシー（OWS custom executable）は**ユーザー環境の vault に存在する**ため、backend で policy を更新したら**vault のポリシーを再登録（`ows policy create`）して同期**する必要がある。同期前後で版が食い違わないよう、backend は `(policy_id, policy version)` を intent に載せ、Layer A は自分が持つ版と一致しない場合は安全側に拒否する。撤回（失効）は backend 無効化とオンライン SDK/agent への `ows key revoke` command 配送の両方で効かせる（[4.12 #6](#412-未解決事項)）。

## 4.9 データモデル（最小）

```text
delegation_grants:
  grant_id, wallet, agent_id, status(active/revoked/expired),
  subly_data_plane_token_ref, ows_local_key_ref, signing_policy_id,
  created_by(admin sub), created_at, expires_at, version

signing_policies:
  policy_id, version,
  per_tx_cap_raw_usdc, asset_allowlist,
  instruction_allowlist,
  seller_allowlist_static(payTo[]), 
  rolling_caps{daily_raw, weekly_raw, monthly_raw},
  conditional_yield{enabled, fallback: allow_principal|require_approval|reject},
  velocity{window_sec, max_count},
  allowed_actions(payment/deposit/withdraw/swap/yield_realize),
  feePayer_expected_rule

spend_counters:               -- Layer B ローリング集計（audit_log の投影 cache、正本ではない [09 §9.7]）
  wallet, window_kind(day/week/month), window_start,
  spent_raw_usdc, rebuilt_from_seq, version
  -- reserved_raw_usdc は持たない（事前 reservation 廃止）

policy_decisions:             -- 監査（[07]）
  decision_id, wallet, agent_id, grant_id, intent_id,
  layer(A/B), result(allow/deny), reason_code,
  evaluated_caps_json, observed_at
```

動的 allowlist/denylist は別テーブル（seller_lists）で持ち、policy から参照する。

## 4.10 エラーと失敗モード

```text
policy_grant_missing          有効な Grant が無い
policy_grant_revoked          Grant が失効
policy_grant_expired          Grant が期限切れ
policy_action_not_allowed     その action は不許可
policy_per_tx_cap_exceeded    per-tx 上限超過（Layer A）
policy_rolling_cap_exceeded   日/週/月 上限超過（Layer B）
policy_seller_not_allowed     allowlist 外 / denylist 該当
policy_asset_not_allowed      非対応 asset
policy_instruction_rejected   未知/不許可 instruction（Layer A）
policy_velocity_exceeded      頻度超過
policy_yield_insufficient     利回り内条件を満たさず fallback=reject
policy_requires_approval      fallback=require_approval（自律署名しない）
policy_feepayer_mismatch      feePayer 想定不一致（Layer A）
policy_intent_mismatch        intent 不一致（Layer A・盲目署名拒否）
```

`policy_requires_approval` と `policy_yield_insufficient` は「異常」ではなく正常な制御結果。UX で区別する。

## 4.11 監査

すべてのポリシー判定（allow/deny・理由・評価した上限値）を `policy_decisions` に記録し、[07](07-audit-compliance.md) の監査ログ・CSV/API export に流す。エンプラはこれを「なぜこの支払いが通った/止まった」の証跡として使う。

## 4.12 未解決事項

ここは M1 gate / M2 / 後続 UX の分類である。M1 で実装を止めるのは #1 と #6 の実機検証だけ。

1. **Layer A（OWS custom executable）の表現力 → ✅ 方向性は表現可能 / 実装は M1 gate**: per-tx 上限・命令種別 allowlist・静的 seller allowlist・feePayer 検証は **OWS custom executable で表現可能**（`PolicyContext` に tx 全体・`policy_config` に閾値、復号前・fail-closed）。**ただし Solana tx は `raw_hex` のみ渡る（OWS のパースは EVM 限定）ため、intent 一致には `SublyPolicyContext` sidecar 入力契約が必須**（[03 §3.13](03-wallet-and-signing.md)）。残作業は Solana デコーダ＋sidecar 突合の実装と fail-closed テストで、mainnet 自律署名前に必須。表現できない状態系（ローリング上限・利回り）は元から Layer B。
2. **ローリング窓の正確な定義 → ✅ 確定**: 日/週/月の境界・タイムゾーン・繰越なしは [06 §6.10](06-defi-yield.md) を正とする。
3. **動的 allowlist の反映遅延**: M1 は policy version 不一致を fail-closed にする。管理画面更新の体感 SLA は M3 UX/運用で詰める。
4. **条件付き利回りの fallback UX**: M2/M3。`require_approval` 時の人手承認導線（誰がどこで承認するか）を [08](08-enterprise-controls.md) で設計。
5. **複数 Grant → M1 は不採用**: 原則 1 agent = 1 active Grant。役割分担で複数必要になる場合は後続で、評価順位を別設計にする。
6. **Layer A ポリシーの同期/撤回の即時性 → ✅ 一部確定（2026-06-28 調査）**: OWS はポリシーを毎署名時にローカル評価するため**更新は OWS 内で即時反映**、`ows key revoke` は API キーファイル削除で**即時無効**（[03 §3.13 実機調査の確定事項](03-wallet-and-signing.md)）。Subly は OWS local agent token を保持しないため、backend 側は grant 無効化で新規 prepare を即時停止し、OWS 側の revoke はオンライン SDK/agent への command 配送で反映する。残る遅延は **OWS 内部ではなく backend→エージェント環境ローカル vault への伝播経路**にある。残作業は、その伝播チャネルの実装（version 突合・再登録/失効 command の配送）、**オフライン/分断 vault の扱い**、伝播 SLA の確定（[4.8](#48-並行性) / [08 §8.6](08-enterprise-controls.md)）。
