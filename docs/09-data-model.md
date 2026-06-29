# 09. Data Model（統合スキーマ）

最終更新: 2026-06-28 JST

本書は 03–08 に分散したデータモデルを**正規化して一本化した正本**である。各章のテーブルは「その関心領域から見た部分ビュー」であり、永続スキーマの正は本書とする（[04 §4.9](04-policy-engine.md) / [05 §5.11](05-payments-x402-mpp.md) / [06 §6.12](06-defi-yield.md) / [08 §8.11](08-enterprise-controls.md) が本書へ統合を委譲）。

> 本書は論理スキーマ（テーブル・列・関係・制約）を定める。物理 DDL・索引チューニング・マイグレーション SQL は実装時（[11](11-implementation-plan.md)）に落とす。DB は PostgreSQL（国内リージョン、[07 §7.8](07-audit-compliance.md)）を前提とする。

## 9.1 設計原則

> **アーキテクチャ決定（2026-06-29, DB 最小化＝audit_log 単一正本／blast-radius 縮小）— 以下の詳細スキーマに優先する。** （注: これは「資金状態の正本を DB に置かない」データ最小化・復元性の話。非カストディ性そのものは鍵を持たない署名アーキが担う。）
> Subly の DB が持つ**唯一の正本（権威）は `audit_log`（append-only hash-chain, 9.9）**である。資金状態（残高・Kamino position・exchange rate・spendable yield）は**チェーンを正本**としてその都度ライブ取得する。`principal_basis`・ローリング集計（`spend_counters`）・`wallet_positions`・reservation などの派生値は **`audit_log` ＋ チェーンから導出する非権威な投影（projection）**であり、性能のために materialized cache として保持してよいが、いつでも `audit_log` の再生＋チェーン読みで再構築でき、失っても資金・監査の真実を失わない（disposable）。よって本書の `wallet_positions` / `spend_counters` 等のテーブルは「**正本テーブルではなく、再構築可能な投影キャッシュ**」として読むこと。`action_intents` / `approval_requests` は in-flight 決済・承認待ちの**一時的な作業状態（working state, 非権威・期限付き・破棄可能）**であり、終端後の永続記録は `audit_log` に残す。
> **二重払い／二重支払いの最終ガードは DB の reservation ロックではなく、(1) ユーザー自身の USDC ATA のオンチェーン残高（足りなければ tx がオンチェーンで失敗）と (2) facilitator の同一支払い再試行セマンティクス**に置く。よって独立した `reservations` テーブルは持たない（§9.7）。ポリシー強制点はローカル OWS signer（Layer A）＋ backend 事前チェック（Layer B）で、Layer B のローリング集計は `audit_log` の投影として読む。投影が陳腐でも資金は失われない（最悪ケース＝オンチェーンで失敗する doomed tx）。
> トレードオフ（明示）: 事前 reservation を持たないため、同一 wallet からの同時決済が両方 Layer B を通過し片方がオンチェーンで失敗し得る（資金喪失ではない）。「元本を割らない」保証は、利回りをユーザー ATA へ現金化してから ATA 残高を硬いガードに払う構成（[06 §6.5](06-defi-yield.md)）で担保する。

1. **テナント分離**: 共有マスタ（9.11 `seller_screening`）を除き、**直接クエリ/集計対象のテーブルは `org_id` 列を持つ**（RLS・越境防止を join なしで効かせる）。1:1 の detail テーブル（9.5）だけは親 `action_intents` 経由で org を継承する（ただし org スコープ UNIQUE を持つ `payment_details` は索引のため `org_id` を非正規に保持）。越境参照を禁止（[08 §8.2](08-enterprise-controls.md) / [07 §7.3](07-audit-compliance.md)）。
2. **raw integer 一本化**: 金額・share・rate はすべて raw integer（USDC=6 decimals、share/rate は各 raw）を文字列/数値整数列で持つ。浮動小数 (`number`/`float`) を金額に使わない（[04 §4.3](04-policy-engine.md) / [06 §6.3](06-defi-yield.md)）。列名は `*_raw_usdc` / `*_raw`（share）/ `*_scaled`（rate）で単位を明示。
3. **非カストディ整合**: スキーマは**秘密鍵を一切保持しない**。`wallets` は公開鍵と signer 種別のみ（[03 §3.1](03-wallet-and-signing.md) / [07 §7.5](07-audit-compliance.md)）。
4. **署名 envelope の単一スパイン**: すべての署名対象操作（payment / yield_realize / deposit / withdraw / swap）は `action_intents` を共通の冪等・署名・状態スパインとし、型固有項目は 1:1 の detail テーブルに分離する（[03 §3.4](03-wallet-and-signing.md)。05/06 の個別テーブル重複をここで解消）。
5. **append-only 監査スパイン**: `audit_log` を hash-chain の追記専用台帳とし、`policy_decisions` / `admin_audit` 等の型別ソーステーブルはそこへ流す（[07 §7.2](07-audit-compliance.md)）。`seq` は org 単位で直列採番し、payload を record hash の対象に含める。
6. **冪等性キーの明示**: `action_intents.intent_id`（Subly 採番）と業務一意キー（`seller_request_id` 等）を分離して保持（[05 §5.7/§5.8](05-payments-x402-mpp.md)）。
7. **派生値は投影、正本はチェーン＋audit_log**: ローリング集計・principal_basis・position は `audit_log` ＋ チェーンから導出する非権威な投影キャッシュ（上記決定）。再構築時の整合に `version`（楽観ロック）列を置く。DB の reservation ロックには依存しない（二重払いガードは ATA 残高＋facilitator 再試行、[06 §6.5/§6.11](06-defi-yield.md)）。
8. **時刻**: 永続は UTC（`timestamptz`）。会計/課金/ローリング窓の境界判定は JST で行う（[06 §6.10](06-defi-yield.md) / [07 §7.2](07-audit-compliance.md)）。`*_at` は UTC 実値、窓キーは JST 由来の派生値。

## 9.2 エンティティ関係（俯瞰）

```text
orgs ─┬─< org_users                         (人間・SSO ID)
      ├─< agents ──1:1── wallets             (1 agent = 1 wallet = 1 keypair, [08 §8.2])
      │       │              └─< wallet_positions ─< sync_events
      │       └─1:1─ delegation_grants ──> signing_policies (version)
      │                                        └─ seller_lists (動的 allowlist/denylist)
      ├─< action_intents ─┬─1:1─ payment_details      (working state・非権威)
      │      │            ├─1:1─ yield_realize_details ──> (payment intent)
      │      │            ├─1:1─ deposit_details
      │      │            ├─1:1─ withdraw_details
      │      │            └─1:1─ swap_details
      ├─< spend_counters               (ローリング集計・audit_log の投影 cache)
      ├─< agent_activity               (課金・audit_log から導出)
      ├─< emergency_actions            (緊急停止)
      ├─< approval_requests            (working state・非権威)
      └─< audit_log ─┬─ policy_decisions     ← DB の唯一の正本（hash-chain）
                     └─ admin_audit
```

- **1 org : N agents**、**1 agent : 1 wallet : 1 active grant**（[08 §8.2](08-enterprise-controls.md)）。
- `wallet`（Solana 公開鍵）はテナント内で agent と 1:1。`wallets` を実体テーブルとし、他テーブルは `wallet_pubkey` で参照する（旧 04/06 の `wallet` カラム＝この公開鍵）。

## 9.3 アイデンティティ / 鍵（[08](08-enterprise-controls.md) / [03](03-wallet-and-signing.md)）

```text
orgs:
  org_id            PK
  name
  sso_config_json   -- saml/oidc 設定（[08 §8.3]）
  ip_allowlist_cidr -- cidr[]（[08 §8.5]）
  default_security_mode  -- standard|customer_managed_key|private_deployment
  plan
  status            -- active|suspended
  created_at

org_users:
  org_id            FK orgs
  user_sub          -- SSO subject（IdP 一意）
  email
  roles             -- owner|admin|operator|auditor|finance の集合（[08 §8.4]）
  status            -- active|disabled
  created_at
  PK (org_id, user_sub)

agents:
  agent_id          PK
  org_id            FK orgs
  display_name
  wallet_pubkey     -- FK wallets。agent と 1:1
  active_grant_id   -- FK delegation_grants（1 アクティブ、[04 §4.4]）
  security_mode     -- standard|customer_managed_key（private_deployment は org 単位、[08 §8.9]）
  status            -- active|paused|revoked
  created_by        -- org_users.user_sub
  last_signed_at
  created_at
  UNIQUE (org_id, wallet_pubkey)

wallets:                      -- 公開鍵と signer 種別のみ。秘密鍵は持たない
  wallet_pubkey     PK        -- Solana ed25519 address
  org_id            FK orgs
  agent_id          FK agents -- 1:1（UNIQUE。これが 1:1 の権威）
  signer_kind       -- local_ows|customer_kms|embedded（[03 §3.6]）
  ows_key_ref       -- OWS scoped key の参照（local_ows 時、秘密鍵ではない）
  status            -- active|paused|revoked|rotating
  created_at
```

- `wallets` に秘密鍵・復号材料は持たない。`ows_key_ref` は OWS の鍵ハンドル参照に留める（[03 §3.9](03-wallet-and-signing.md)）。
- `agents` と `wallets` は相互参照になるため、**1:1 の権威は `wallets.agent_id`（UNIQUE）**に置き、`agents.wallet_pubkey` は参照用の非正規列とする。循環 FK は deferrable 制約か wallets 先行作成で扱う（[9.13](#913-索引制約要点)）。
- `agents.security_mode` は standard / customer_managed_key（agent 単位）。private_deployment は `orgs.default_security_mode`（org/インスタンス単位、[08 §8.9](08-enterprise-controls.md)）。

## 9.4 委譲とポリシー（[04](04-policy-engine.md) / [03 §3.5](03-wallet-and-signing.md)）

```text
delegation_grants:
  grant_id          PK
  org_id            FK orgs
  wallet_pubkey     FK wallets
  agent_id          FK agents
  status            -- active|revoked|expired
  subly_data_plane_token_ref -- Subly API 用 token のハッシュ参照（平文は初回表示のみ、[10 §10.1]）
  ows_local_key_ref -- ローカル OWS vault の key/policy 参照。OWS agent token の平文は Subly に保存しない
  signing_policy_id FK signing_policies
  created_by        -- admin の user_sub（[04 §4.4]）
  created_at
  expires_at
  version
  -- 制約: 1 agent につき status=active は最大 1（部分 UNIQUE、[04 §4.4]）

signing_policies:
  policy_id         PK
  org_id            FK orgs
  version           PK 構成（policy_id, version）。intent に載せ Layer A が版突合（[04 §4.8]）
  per_tx_cap_raw_usdc            -- Layer A。必須（保守的デフォルト、[04 §4.4]）
  asset_allowlist               -- mint[]（USDC 等）
  instruction_allowlist         -- 許可命令種別
  seller_allowlist_static       -- payTo[]（Grant 埋め込みの静的リスト・Layer A）
  rolling_caps_json             -- {daily_raw, weekly_raw, monthly_raw}（Layer B）
  conditional_yield_json        -- {enabled, fallback: allow_principal|require_approval|reject}
  velocity_json                 -- {window_sec, max_count}
  allowed_actions               -- payment|deposit|withdraw|swap|yield_realize の集合
  fee_payer_expected_rule       -- feePayer 想定（[03 §3.11]）
  created_at

seller_lists:                   -- 動的 allowlist/denylist（Layer B、[04 §4.9]）
  org_id            FK orgs
  list_id           PK
  kind              -- allow|deny
  pay_to            -- seller wallet
  source            -- manual|external_feed
  screening_ref     -- seller_screening への参照（任意、[09.11]）
  updated_by, updated_at
```

- `signing_policies` は**不変版管理**: 変更は新 `version` を作る。`delegation_grants.signing_policy_id` と intent の `(policy_id, version)` で評価時点を一意化（[04 §4.8](04-policy-engine.md)）。
- per-tx 上限なしの「無制限 Grant」は作れない（API バリデーション、[04 §4.4](04-policy-engine.md)）。

## 9.5 署名 intent スパイン（[03 §3.4](03-wallet-and-signing.md) / [05](05-payments-x402-mpp.md) / [06](06-defi-yield.md)）

すべての署名対象操作の**共通 envelope**。型固有は detail テーブルに 1:1 で分離する。これにより 05 の `payment_intents` と 06 の `yield_realizations`/`deposit_intents`/`withdrawal_intents` の重複項目（wallet/agent/grant/status/tx/idempotency）を共通化する。

```text
action_intents:                 -- 署名・冪等・状態の単一スパイン
  intent_id         PK          -- Subly 採番（idempotency。旧 payment_id/realize_id はこれ）
  org_id            FK orgs
  wallet_pubkey     FK wallets
  agent_id          FK agents
  grant_id          FK delegation_grants
  policy_id, policy_version      -- 評価時点の policy（[04 §4.8]）
  action_type       -- payment|yield_realize|deposit|withdraw|swap
  submitter         -- facilitator（payment）|subly_sponsor（Kamino 操作）（[05 §5.2]/[03 §3.7]）
  fee_payer_expected
  network
  compute_budget_json
  prepared_message_hash          -- 組み立て済み message hash（[03 §3.4]）
  policy_context_hash            -- Layer A に渡す SublyPolicyContext sidecar の canonical hash（[03 §3.13]）
  signed_payload_encrypted       -- 署名済み tx/payload（retry 再送用。短期・暗号化・TTL 必須、[05 §5.7]）
  signed_payload_expires_at      -- blockhash 失効または intent expiry の早い方。失効後は削除
  recent_blockhash
  last_valid_block_height
  status            -- prepared|approval_required|signed|sent|settled|failed|expired
                    --  approval_required = 人手承認待ち。署名済み payload は無い
                    --  sent  = payment:PAYMENT-SIGNATURE 引渡し / Kamino:Subly submit 済み
                    --  settled = on-chain 確認済み（[05 §5.5]）
  tx_signature      -- payment:settlement_tx（facilitator submit を観測）/ Kamino:submit tx
  terminal_at
  created_at
  expires_at
  version
```

型固有 detail（各 `intent_id` で `action_intents` と 1:1）:

```text
payment_details:                -- [05 §5.11]
  intent_id         PK/FK action_intents
  org_id            FK orgs     -- org スコープ UNIQUE のため非正規保持（9.1 原則 1）
  rail              -- x402|mpp
  seller_request_id -- seller 採番の請求一意キー（intent_id とは別物、[05 §5.8]）
  http_method, canonical_resource_url, request_body_hash
  request_binding_hash           -- リプレイ防止（[05 §5.8]）
  asset_mint, amount_raw_usdc
  pay_to, seller_usdc_ata
  source_usdc_ata                -- = エージェント自身の ATA
  route             -- direct|yield_realize_then_pay
  yield_realize_intent_id        -- route=yield_realize_then_pay 時に前段 realize を指す（[05 §5.6]）
  UNIQUE (org_id, rail, seller_request_id, request_binding_hash)  -- 二重払い防止の業務鍵

yield_realize_details:          -- [06 §6.12]
  intent_id         PK/FK action_intents
  vault, share_mint
  payment_intent_id              -- この現金化が紐づく payment（冪等、[06 §6.6]）
  required_withdraw_raw_usdc
  shares_to_redeem_raw, max_shares_to_redeem_raw
  destination_usdc_ata           -- = エージェント自身の ATA（必須、[06 §6.6]）
  estimated_fee_debt_raw_usdc
  principal_basis_before_raw_usdc
  post_position_value_raw_usdc

deposit_details:                -- [06 §6.8]
  intent_id         PK/FK action_intents
  vault, share_mint, source_usdc_ata
  amount_raw_usdc
  actual_delta_usdc_raw, actual_delta_shares_raw   -- 確認後の on-chain delta
  principal_basis_before_raw_usdc, principal_basis_after_raw_usdc

withdraw_details:               -- [06 §6.8] normal withdraw（元本含む）
  intent_id         PK/FK action_intents
  vault, share_mint, destination_usdc_ata          -- エージェント自身の通常 ATA
  requested_shares_raw, max_shares_raw, instant_only
  actual_delta_usdc_raw
  principal_basis_before_raw_usdc, principal_basis_after_raw_usdc

swap_details:                   -- [06 §6.8] 自ウォレット内
  intent_id         PK/FK action_intents
  input_mint, output_mint
  amount_in_raw, min_amount_out_raw                -- slippage 下限
  owner_ata
  actual_amount_out_raw
```

- `action_intents.status` の `sent` は submitter 種別で意味が変わる（payment=PAYMENT-SIGNATURE 引渡し済みで Subly は broadcast を制御しない／Kamino 操作=Subly が submit）。「消費確定」は payment は on-chain settle 確認（`settled`）、Kamino 操作は submit tx の確認で行う（[05 §5.5](05-payments-x402-mpp.md) / [06 §6.6](06-defi-yield.md)）。
- payment の業務一意鍵 `(rail, seller_request_id, request_binding_hash)` で、retry 時に新 intent を作らず既存 `signed_payload_encrypted` を復号して再送する（[05 §5.7](05-payments-x402-mpp.md)）。保存は blockhash 失効までの短期に限り、payload は KMS 等で暗号化、アプリログ出力禁止、読み取り権限最小化、失効後削除を必須とする。

## 9.6 ポジションと利回り会計（[06](06-defi-yield.md)）

```text
wallet_positions:               -- チェーン＋audit_log の投影 cache（正本ではない、9.1 決定）
  org_id            FK orgs     -- 集計を直接クエリするため保持（9.1 原則 1）
  wallet_pubkey     FK wallets
  vault             -- Kamino vault
  -- signer_kind/policy は wallets/grant 側が権威。position には持たない
  staked_shares_raw, unstaked_shares_raw, total_shares_raw  -- チェーン直読みの観測値
  exchange_rate_scaled           -- 最新観測 rate（payment-critical は都度 SDK/simulation で再取得）
  rate_scale                     -- RATE_SCALE（丸め基準）
  principal_basis_raw_usdc, principal_basis_source  -- audit_log の deposit/withdraw＋チェーンから導出
  fee_debt_raw_usdc
  safety_buffer_raw_usdc
  kamino_position_snapshot_json, kamino_pnl_snapshot_json
  last_synced_slot, rebuilt_from_seq   -- 再構築用（audit_log のどこまで反映済みか）
  version
  status            -- active|needs_baseline_reset|observed_only
  PK (wallet_pubkey, vault)
  -- reserved_raw_usdc は持たない（事前 reservation 廃止、9.1/9.7）

sync_events:
  org_id            FK orgs
  wallet_pubkey, vault
  event_type        -- subly_deposit|kamino_ui_deposit|kamino_ui_withdraw|external_share_move
  tx_signature
  delta_shares_raw, delta_principal_raw_usdc
  classification    -- classified|needs_baseline_reset|observed_only
  source_endpoint, field_path, raw_snapshot_json, observed_slot
  created_at
```

- `principal_basis` は引き上げ/確認のみ可、古い履歴での引き下げ禁止。分類不能は `needs_baseline_reset` で新規決済をブロック（[06 §6.4/§6.9](06-defi-yield.md)）。
- budget code は adapter 正規化済み raw integer のみ読む（Kamino JSON 直 parse 禁止、[06 §6.9](06-defi-yield.md)）。

## 9.7 上限集計（ローリング窓）— audit_log の投影（[04 §4.7](04-policy-engine.md) / [06 §6.10](06-defi-yield.md)）

ローリング上限（Layer B）の集計は、**`audit_log` の支払いイベント（第三者 seller への outflow）を窓で集計した投影**である。専用の正本テーブルは持たず、必要なら下記 `spend_counters` を**再構築可能な materialized cache**として置く（9.1 決定）。

```text
spend_counters:                 -- audit_log の投影（materialized cache。正本ではない）
  org_id            FK orgs      -- 集計を直接クエリするため保持（9.1 原則 1）
  wallet_pubkey, window_kind     -- day|week|month
  window_start                   -- JST 起点（日=00:00 / 週=月 00:00 / 月=1日 00:00）
  spent_raw_usdc                 -- audit_log の terminal 成功支払い（第三者 outflow のみ）を窓集計
  rebuilt_from_seq               -- どの audit_log.seq まで反映済みか（再構築用）
  version
  PK (wallet_pubkey, window_kind, window_start)
```

- 集計対象は**第三者 seller への outflow のみ**。`yield_realize`/`deposit`/自ウォレット `swap` の内部移動は含めない（[04 §4.7](04-policy-engine.md) / [06 §6.8](06-defi-yield.md)）。
- 窓は繰越なし、計上時刻は terminal 成功時刻（[06 §6.10](06-defi-yield.md)）。
- cache は `audit_log` から再構築できるため、ズレ・喪失時は `rebuilt_from_seq` 以降を再生して復元する。
- **決定（2026-06-29、9.1 と整合）**: 専用 `reservations` テーブルは**採用しない**。事前 reservation ロックの代わりに、二重払いガードはユーザー ATA のオンチェーン残高＋facilitator 同一支払い再試行に置く（[06 §6.5/§6.11](06-defi-yield.md)）。`spend_counters`/`wallet_positions` は audit_log＋チェーンの投影で、`reserved_raw_usdc` 列は持たない（旧設計から削除）。

## 9.8 承認待ち（[04 §4.5](04-policy-engine.md) / [10](10-api.md)）

`fallback=require_approval` の支払いは自律署名せず、承認待ち（working state）として保持する。承認後は新しい policy evaluation を取り直す（ローリング上限は `audit_log` の投影をその時点で再集計）。承認済みでも、署名時点で Layer A/B の再評価に失敗したら署名しない。

```text
approval_requests:
  approval_id       PK
  org_id            FK orgs
  intent_id         FK action_intents      -- approval_required 状態の intent
  wallet_pubkey     FK wallets
  agent_id          FK agents
  requested_by      -- agent/workload id
  requested_action  -- payment|yield_realize|deposit|withdraw|swap
  request_summary_json
  reason_code       -- policy_requires_approval 等
  status            -- pending|approved|rejected|expired|cancelled
  approver_sub      -- org_users.user_sub（approved/rejected 時）
  decision_reason
  created_at, expires_at, decided_at
  version
  UNIQUE (intent_id)
```

- `pending` 中は署名済み payload を保持しない。
- `approved` 後は同じ intent をそのまま署名せず、短い expiry の新 intent を作るか、既存 intent の version を進めて再評価する。古い prepared message を承認後に流用しない。
- すべての承認/拒否は `admin_audit` と `audit_log` に流す。

## 9.9 監査・課金・統制（[07](07-audit-compliance.md) / [08](08-enterprise-controls.md)）

```text
audit_sequences:                -- org 単位の hash-chain 採番を直列化
  org_id            PK/FK orgs
  last_seq
  last_hash
  version

audit_log:                      -- hash-chain 追記専用スパイン（[07 §7.2]）
  audit_id          PK
  org_id            FK orgs
  seq               -- org 内連番
  prev_hash, record_hash         -- 改ざん検知の連鎖
  event_type        -- payment|yield_realize|deposit|withdraw|swap|policy_decision
                    --  |signing|grant_change|sync|admin_action
  ref_id            -- 関連エンティティ（intent_id/grant_id/decision_id 等）
  payload_json      -- イベント主フィールド（[07 §7.2] の表）
  on_chain_tx       -- 資金移動は settlement_tx 等にリンク（[07 §7.2]）
  occurred_at_utc, occurred_at_jst
  UNIQUE (org_id, seq)

policy_decisions:               -- Layer A/B 判定（[04 §4.9]）。audit_log へ流す
  decision_id       PK
  org_id            FK orgs
  wallet_pubkey, agent_id, grant_id, intent_id
  layer             -- A|B
  result            -- allow|deny
  reason_code       -- [04 §4.10]
  evaluated_caps_json
  observed_at

agent_activity:                 -- per-active-agent 課金（[08 §8.8]）
  org_id            FK orgs
  agent_id          FK agents
  billing_period    -- JST 暦月
  first_active_at
  signed_count
  billable          -- 有効 grant かつ signed_count>=1（[08 §8.8]）
  PK (org_id, agent_id, billing_period)

emergency_actions:              -- 緊急停止（[08 §8.6]）
  action_id         PK
  org_id            FK orgs
  scope             -- agent|org（agent=wallet 1:1、[08 §8.6]）
  target            -- agent_id（scope=agent）/ null（scope=org）
  action            -- pause|resume
  actor_sub
  reason
  created_at, propagated_at      -- vault 失効伝播完了（[08 §8.6] 即時性の限界）

admin_audit:                    -- 管理操作（[08 §8.10]）。audit_log へ流す
  org_id            FK orgs
  audit_ref         PK
  actor_sub
  action            -- role_change|grant_create|grant_revoke|emergency_pause
                    --  |ip_allowlist_change|sso_config_change|export
  target
  before_json, after_json
  ip
  created_at
```

- `policy_decisions` / `admin_audit` は型別ソース。正本イベント列は `audit_log` に hash-chain で連鎖させる（二重保持ではなく、検索容易な型別テーブル＋改ざん検知スパインの役割分担）。
- hash-chain append は `audit_sequences` の `(org_id)` 行を `SELECT ... FOR UPDATE` して `seq/prev_hash/record_hash` を採番する。DB 権限または trigger で `audit_log` の update/delete を禁止する。Phase 0 はこの DB 制約まで入れ、CSV/export は Phase 5 で仕上げる。
- `record_hash` は `org_id|seq|prev_hash|event_type|ref_id|payload_json canonical form|on_chain_tx|occurred_at_utc` を含める。検索用の型別テーブルだけを改変しても hash-chain が変わらない問題を避けるため、監査で説明したい主フィールドは payload に複製する。
- 課金 `billable` は監査の署名イベント（`audit_log.event_type=signing`）から導出し突合可能（[08 §8.8](08-enterprise-controls.md)）。

## 9.10 状態遷移（正準）

`action_intents.status`:

```text
prepared --(署名)--> signed --(引渡し/submit)--> sent --(on-chain 確認)--> settled
   │                   │                           │
   ├──> approval_required --(承認後に再評価)--> prepared
   └──> expired        └──> failed <───────────────┘   (terminal で audit_log に記録、working state は破棄可)
```

- payment は `sent` 後 Subly が broadcast を制御しないため、`failed` 判定は「先行 tx の blockhash 失効（`last_valid_block_height` 超過）かつ on-chain 未着」で確定（[05 §5.7](05-payments-x402-mpp.md)）。それまで短期・暗号化保存した `signed_payload_encrypted` から同一 payload を再送して冪等にする。
- 終端（`settled`/`failed`/`expired`）で `audit_log` に確定イベントを追記し、`spend_counters` 投影を更新する。事前 reservation の consume/release は無い（二重払いガードは ATA 残高＋facilitator 再試行、9.7）。

`grant`/`agent`/`wallet`: `active → paused → active`（緊急停止/再開）、`* → revoked`（失効・不可逆）。

## 9.11 共有マスタ・参照系

```text
seller_screening:               -- 制裁/リスク screening 結果（[07 §7.9]）。テナント横断の共有マスタ
  pay_to            PK
  screening_status  -- clear|flagged|blocked
  source, screened_at
```

- 共有マスタはテナント越境データではない（公開リスト由来）。テナント固有の許可/禁止は `seller_lists`（9.4）で各 org が上書き。

## 9.12 共通列規約

- **ID**: ULID/UUID を基本。`wallet_pubkey` は Solana base58 公開鍵。
- **金額/share/rate**: raw integer を `numeric`（精度確保）または文字列で保持。算術は raw integer で行い、丸めは [06 §6.3](06-defi-yield.md) の方向規則（増やす値=切り捨て、コスト=切り上げ）。
- **時刻**: `*_at` は `timestamptz`(UTC)。JST 派生（窓キー・課金期間）は別列に明示（9.1 原則 8）。
- **JSON 列**: `*_json` はスキーマ付き（アプリ層 validation）。検索が要る項目は列に正規化済み（JSON に隠さない）。
- **version**: 楽観ロック対象テーブル（grants/positions/spend_counters/action_intents）に必須。

## 9.13 索引・制約（要点）

- すべての業務テーブルに `(org_id, ...)` 複合索引。クエリは org スコープ必須。
- `delegation_grants`: 部分 UNIQUE `(agent_id) WHERE status='active'`（1 アクティブ grant、[04 §4.4](04-policy-engine.md)）。
- `agents`: UNIQUE `(org_id, wallet_pubkey)`、`wallets.agent_id` UNIQUE（1:1、[08 §8.2](08-enterprise-controls.md)）。`agents ⇄ wallets` の相互 FK は **deferrable** とし、トランザクション内で両行を挿入（権威は `wallets.agent_id`、9.3）。
- `payment_details`: UNIQUE `(org_id, rail, seller_request_id, request_binding_hash)`（二重払い防止、[05 §5.7](05-payments-x402-mpp.md)）。
- `audit_log`: UNIQUE `(org_id, seq)`、`record_hash` 連鎖検証（追記専用・更新/削除禁止を DB 権限/トリガで担保）。**DB の唯一の正本**（9.1）。
- `audit_sequences`: PK `(org_id)`、append 時に row lock。
- `approval_requests`: UNIQUE `(intent_id)`、`status='pending'` の一覧索引 `(org_id, agent_id, created_at)`。working state（非権威）。
- `spend_counters`/`wallet_positions`: PK が `(wallet, 窓/vault)`。**audit_log＋チェーンから再構築可能な投影 cache**で、`rebuilt_from_seq` 以降を再生して復元できる。専用 `reservations` テーブルは持たない（9.7）。

## 9.14 各章テーブル → 本書の対応

| 章のテーブル | 本書での扱い |
|------|------|
| 04 `delegation_grants`/`signing_policies`/`spend_counters`/`policy_decisions`/`seller_lists` | 9.4 / 9.7 / 9.9。`wallet`→`wallet_pubkey` に統一 |
| 05 `payment_intents` | `action_intents`(共通) ＋ `payment_details`(固有) に分割（9.5） |
| 06 `wallet_positions`/`sync_events` | 9.6 |
| 06 `yield_realizations`/`deposit_intents`/`withdrawal_intents` | `action_intents` ＋ 各 detail（9.5）。`realize_id`→`intent_id` |
| 08 `orgs`/`org_users`/`agents`/`agent_activity`/`emergency_actions`/`admin_audit` | 9.3 / 9.9。`agents.wallet`→`wallet_pubkey`、`wallets` 実体化 |
| 07 監査ログ | `audit_log`(hash-chain) ＋ 型別ソース（9.9） |
| 04/10 approval | `approval_requests`（9.8） |

## 9.15 未解決事項

ここは運用・後続オプションの詰め。M1 の migration は [11 §11.6 Phase 0](11-implementation-plan.md) の DoD を満たせば着手可能。

1. **保持期間とパーティション**: `audit_log`/`action_intents` の保持期間（[07 §7.11 #6](07-audit-compliance.md)）に応じた時系列パーティション設計。
2. **embedded signer の鍵参照**: 後続オプションのメール作成 embedded（Privy/Turnkey）で `wallets` がどの参照を持つか（海外鍵基盤の所在、[07 §7.8](07-audit-compliance.md)）。
3. **approval UI/API の詳細**: `approval_requests` のスキーマは確定したが、承認者の quorum、期限切れ通知、承認後の再評価 UX は [10](10-api.md) / [08](08-enterprise-controls.md) で詰める。
