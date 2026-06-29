# 10. API Surface

最終更新: 2026-06-28 JST

本書は Subly backend が公開する HTTP API と、エージェント側 SDK の境界を定める。エンティティは [09](09-data-model.md)、フローは [03](03-wallet-and-signing.md)–[08](08-enterprise-controls.md)。

> 設計の前提（[02 §2.2](02-architecture.md)）: Subly は**鍵を持たない**。ユーザー資金 authority の署名はエージェント環境のローカル signer（`AgentWalletSigner`、[03 §3.3](03-wallet-and-signing.md)）が行う。よって本 API は「**組み立て・ポリシー評価・提出オーケストレーション・監査**」を担い、**秘密鍵も署名権限も受け取らない**。クライアントが渡すのは署名済み payload のみ。

M1 実装対象は `action_type=payment` / `rail=x402` / `route=direct` に固定する。`yield_realize|deposit|withdraw|swap`、`route=yield_realize_then_pay`、MPP adapter、backend proxy submit は M2 以降で、M1 では feature flag off または `501 not_enabled` で返す。

## 10.1 2つの認証プレーン

[02 §2.2](02-architecture.md) の2レイヤーに対応して API も2面ある。

| プレーン | 利用者 | 認証 | スコープ |
|---------|-------|------|---------|
| **Control Plane**（管理） | 人間（管理者） | ログイン（非エンプラ=Google OAuth＋MFA / エンプラ=SSO・SAML/OIDC＋SCIM、[08 §8.3](08-enterprise-controls.md)）→ セッション Bearer。RBAC（[08 §8.4](08-enterprise-controls.md)） | org 全体。ロールで制限。IP allowlist（[08 §8.5](08-enterprise-controls.md)）適用 |
| **Data Plane**（エージェント） | エージェント/ワークロード | `Authorization: Bearer <subly_data_plane_token>`（Subly backend 用。grant に対応、[03 §3.13](03-wallet-and-signing.md)） | **1 agent = 1 wallet = 1 grant**（[08 §8.2](08-enterprise-controls.md)）に限定。SSO しない |

- Data Plane トークンは grant に 1:1。トークンから `(org, agent, wallet, grant, policy)` が一意に決まり、リクエストは自動的にそのスコープに閉じる。
- OWS の scoped agent token は**ローカル vault を開けて署名するためのローカル資格情報**であり、Subly API 認証には使わない。Subly backend は OWS ローカルトークンの平文を受け取らず、保持もしない（[03 §3.13](03-wallet-and-signing.md)）。
- Control Plane は SSO 必須。`auditor`/`finance` は読み取り/エクスポート系のみ（[08 §8.4](08-enterprise-controls.md)）。
- 全エンドポイントは `org_id` を**認証主体から導出**する（パスに org を取らない＝越境不能、[09 §9.1](09-data-model.md)）。
- Data Plane で `{wallet}`/`{agent_id}`/`{intent_id}` をパスに取る場合、**トークンのスコープと一致しなければ 403**（他 agent/wallet を操作不能、[10.10](#1010-非カストディ--セキュリティ整合)）。

## 10.2 共通規約

- **ベース**: `https://api.subly.example/v1`（国内リージョン、[07 §7.8](07-audit-compliance.md)）。バージョンはパス `/v1`。
- **金額表現**: raw integer は**文字列**で送受（JS の `number` 桁落ち回避、[09 §9.12](09-data-model.md)）。例 `"amount_raw_usdc": "5000000"`。
- **冪等性**: 変更系は `Idempotency-Key` ヘッダ必須。`intents` は本文の `intent_id`/業務一意鍵でも冪等（[05 §5.7](05-payments-x402-mpp.md)）。
- **時刻**: ISO8601 UTC。会計/窓は JST 派生を別途返す（[09 §9.1](09-data-model.md)）。
- **ページング**: cursor 方式（`?limit=&cursor=`）。一覧は `{ items, next_cursor }`。
- **エラー封筒**: 全エラー共通形（[10.9](#109-エラー封筒)）。コードは [04 §4.10](04-policy-engine.md)/[05 §5.12](05-payments-x402-mpp.md)/[06 §6.13](06-defi-yield.md) を踏襲。
- **監査**: すべての変更系・署名系・エクスポートは `audit_log`（[09 §9.9](09-data-model.md)）に記録。

## 10.3 Data Plane — 決済 / 操作（エージェント）

エージェント SDK と backend の境界。**署名はクライアント側ローカル signer**で行うため、フローは「prepare（backend）→ sign（クライアント）→ submit/settle」の3段。

### 10.3.1 intent の prepare

```
POST /v1/intents
```

402 を受けた、または Kamino 操作をしたいエージェントが、署名対象の canonical message を得る。backend は **Layer B ポリシー**（[04 §4.6](04-policy-engine.md)）を評価し、利回り経路を確定（[04 §4.5](04-policy-engine.md)）、ローリング上限を `audit_log` から再集計して評価（事前 reservation なし、[09 §9.1/§9.7](09-data-model.md)）して canonical tx、`SignedActionIntent`（[03 §3.4](03-wallet-and-signing.md)）、Layer A に渡す `SublyPolicyContext` sidecar（[03 §3.13](03-wallet-and-signing.md)）を組み立てる。

Request（payment 例。402 challenge を渡す）:

```jsonc
{
  "action_type": "payment",
  "idempotency_key": "...",
  "payment": {
    "rail": "x402",
    "challenge": { /* seller の 402 accepts[] 等そのまま（5.3 で parse）*/ },
    "request": { "http_method": "GET", "url": "https://...", "body_hash": "..." }
  }
}
```

Request（Kamino 操作。`action_type` を変える）:

```jsonc
{ "action_type": "yield_realize|deposit|withdraw|swap", "...": "各 detail（[09 §9.5]）" }
```

M1 では上記 Kamino 操作 request は受け付けない。API shape だけ先に確保し、実処理は Phase 4（M2）で有効化する。

Response `201`:

```jsonc
{
  "intent_id": "...",                         // 今すぐ署名する intent
  "action_type": "yield_realize|payment|deposit|withdraw|swap",  // 今署名する操作
  "route": "direct|yield_realize_then_pay",   // 利回り経路（[04 §4.5]）
  "next_action": "payment",                   // route=yield_..._then_pay の残段（無ければ null）
  "canonical_message": "base64(serialized solana message)",  // intent_id の署名対象（[03 §3.4]）
  "intent": { /* SignedActionIntent 全フィールド。クライアント signer が突合（盲目署名禁止）*/ },
  "policy_context": { /* SublyPolicyContext。Layer A custom executable へ渡す sidecar */ },
  "submitter": "facilitator|subly_sponsor",   // 誰が submit するか（[05 §5.2]/[06 §6.8]）
  "expires_at": "..."
}
```

- `route=yield_realize_then_pay` のとき、**prepare はまず realize intent だけを返す**（`action_type=yield_realize`・`next_action=payment`）。SDK は realize を sign→submit→**on-chain 確認後**に payment を再 prepare して sign する（順序必須、[05 §5.6](05-payments-x402-mpp.md)）。この 2 段は SDK が隠蔽する（[10.7](#107-高レベル-sdk-ヘルパ)）。1 prepare で両 intent を返す案は採用しない。realize 前に payment source balance が確定せず、非アトミック中間障害の扱いが複雑になるため。
- Layer B 拒否時は本エンドポイントが `4xx` ＋ ポリシーエラーコード（[04 §4.10](04-policy-engine.md)）。署名は走らない。
- **deposit/withdraw も同じ 3 段**を通る（署名が要るため）。これらは「ユーザー操作」だが Subly は鍵を持たないので、**signer のある環境（SDK/CLI）から起点**する。管理者が console で「withdraw を依頼」しても、最終署名は wallet の signer 側で行われる（[03 §3.1](03-wallet-and-signing.md)/[06 §6.8](06-defi-yield.md)）。

### 10.3.2 署名済み payload の提出

```
POST /v1/intents/{intent_id}/signature
```

クライアントのローカル signer が **Layer A**（[04 §4.2](04-policy-engine.md)、tx と `SublyPolicyContext` sidecar の一致・per-tx 上限・asset・命令種別・feePayer・expiry）を通して ed25519 署名した結果を提出する。

Request:

```jsonc
{ "signature": "base64", "signed_payload": "base64(partially-signed tx)" }
```

backend の挙動（`submitter` で分岐、[05 §5.2](05-payments-x402-mpp.md)/[06 §6.6](06-defi-yield.md)）:

- `submitter=subly_sponsor`（Kamino 操作）: backend が **fee payer = Subly sponsor** で sign を足して **submit**。`status=sent`→確認で `settled`。
- `submitter=facilitator`（payment）: backend は submit しない。受け取った `signed_payload` は DB では `signed_payload_encrypted` として短期・暗号化保存し、x402 v2 の **`PAYMENT-SIGNATURE` 用 payload** を返す。legacy seller には adapter が `X-PAYMENT` 形式へ変換してよい。M1 では SDK/client が seller へ直接 retry し、その後 [10.3.3](#1033-payment-の-settle-報告) で結果を報告する。backend proxy は後続オプション。

Response `200`:

```jsonc
{
  "intent_id": "...",
  "status": "signed|sent|settled",
  // payment: signed（payment_signature を返却。seller 送信は未。送信後 10.3.3 で settled へ）
  // Kamino : sent（submit 済み・確認待ち）→ 確認で settled
  "payment_signature": "base64", // payment のみ。seller へ付ける PAYMENT-SIGNATURE
  "legacy_x_payment": "base64",  // legacy x402 seller 用。通常は null
  "tx_signature": "..."          // Kamino 操作で submit 済みなら
}
```

- **署名検証**: backend は提出署名が `canonical_message`/intent に対応するか検証してから扱う（盲目転送しない）。
- **冪等**: 同一 `intent_id` への再提出は二重 submit しない（保存 payload を再利用、[05 §5.7](05-payments-x402-mpp.md)）。

### 10.3.3 payment の settle 報告

```
POST /v1/intents/{intent_id}/settlement
```

payment は seller 側 facilitator が submit するため、クライアントが seller 応答（settlement 結果）を backend に報告し、backend が**on-chain で突合**して会計を確定する（[05 §5.5](05-payments-x402-mpp.md)）。M1 は seller/facilitator response の `PAYMENT-RESPONSE`（x402 v2）または legacy `X-PAYMENT-RESPONSE` 相当から `settlement_tx_signature` を取得できる実在 Solana x402 売り手（例: Nansen＝USDC on Solana）に対応する。長期目標は Solana x402 売り手への対応拡大だが、会計確定に必要な settlement 観測ができない seller は M1 対象外。

Request:

```jsonc
{ "result": "delivered|failed", "settlement_tx_signature": "...", "seller_response_meta": {...} }
```

- `settlement_tx_signature` は `result=delivered` では必須。無い場合は `settlement_unconfirmed` とし、会計確定しない。
- backend は `settlement_tx` を on-chain 確認し、保存済み intent/payment detail と一致した場合のみ `settled`（`audit_log` に確定計上→ローリング集計の投影を更新、[09 §9.7](09-data-model.md)）。未確認なら `settlement_unconfirmed`（[05 §5.12](05-payments-x402-mpp.md)）で reconcile キューへ。
- seller が「配信した」と言っても on-chain 未確認なら確定しない（`delivery_without_settlement`、[05 §5.5](05-payments-x402-mpp.md)）。

### 10.3.4 状態取得・予算照会

```
GET  /v1/intents/{intent_id}                 // status・tx・route・reason
GET  /v1/wallets/{wallet}/budget             // 意思決定用
```

`budget` Response（[06](06-defi-yield.md)/[04](04-policy-engine.md) の現在値。エージェントが「払えるか」を事前判断）:

```jsonc
{
  "wallet": "...",
  "spendable_yield_raw_usdc": "...",         // [06 §6.3]
  "instant_redeem_capacity_raw_usdc": "...", // 流動性ゲート（[06 §6.7]）
  "rolling_remaining": { "daily_raw": "...", "weekly_raw": "...", "monthly_raw": "..." },
  "principal_basis_raw_usdc": "...",
  "position_status": "active|needs_baseline_reset|observed_only"
}
```

- これは**読み取りの目安**。実際の可否は prepare 時の評価が正（並行で変わり得る）。

## 10.4 Control Plane — 委譲 / ポリシー / エージェント（管理者）

`admin` 以上（[08 §8.4](08-enterprise-controls.md)）。すべて `admin_audit`（[09 §9.9](09-data-model.md)）に記録。

```
# エージェント / wallet
GET    /v1/agents
POST   /v1/agents                      // 登録。display_name・security_mode
GET    /v1/agents/{agent_id}
PATCH  /v1/agents/{agent_id}
POST   /v1/agents/{agent_id}/wallet    // 公開鍵を登録（鍵は受け取らない・pubkey のみ、[09 §9.3]）
POST   /v1/agents/{agent_id}/wallet/rotate   // ローテーション開始（[03 §3.8]）

# 委譲 Grant（admin 以上、[04 §4.4]）
GET    /v1/agents/{agent_id}/grants
POST   /v1/agents/{agent_id}/grants    // policy を紐付け発行。per-tx 上限必須（無制限不可）
POST   /v1/grants/{grant_id}/revoke    // 失効＝backend 無効化＋ows key revoke command 配送（[04 §4.4]/[08 §8.6]）

# ポリシー（不変版管理、[09 §9.4]）
GET    /v1/policies
POST   /v1/policies                    // 新 version を作る（既存は不変）
GET    /v1/policies/{policy_id}/versions

# seller allowlist/denylist（動的・Layer B、[04 §4.3]）
GET    /v1/seller-lists
POST   /v1/seller-lists                // allow|deny エントリ
DELETE /v1/seller-lists/{list_id}

# 承認待ち（fallback=require_approval、[09 §9.8]）
GET    /v1/approvals
GET    /v1/approvals/{approval_id}
POST   /v1/approvals/{approval_id}/approve
POST   /v1/approvals/{approval_id}/reject
```

- `POST /grants` は **per-tx 上限なしを 422 で拒否**（[04 §4.4](04-policy-engine.md) 保守的デフォルト）。1 agent に active grant が既存なら置換 or 拒否（1 アクティブ、[04 §4.4](04-policy-engine.md)）。
- **Data Plane トークンの発行**: grant 作成時に backend が **Subly Data Plane token** を発行し（`subly_data_plane_token_ref`、[09 §9.4](09-data-model.md)）、トークン値は**作成応答で一度だけ**返す（以後はハッシュ参照のみ）。これが Data Plane（[10.1](#101-2つの認証プレーン)）の認証情報になる。OWS ローカル agent token は SDK/CLI がローカル vault 内で生成・保持し、Subly には平文を送らない。
- policy は版を切るのみ。既存 grant の参照版は固定（[04 §4.8](04-policy-engine.md)）。
- **ローカル signer の Layer A 同期**: grant/policy 変更は `vault 再登録（ows policy create）` 用の policy bundle / sync command を返し、SDK がローカル vault に反映する（版突合、[04 §4.8](04-policy-engine.md)）。Subly は OWS ローカル agent token を保持しないため、`ows key revoke` はオンライン SDK/agent への revoke command 配送で反映し、`propagated_at` はその確認時刻になる。
- approval を approve しても即署名しない。backend はその時点で policy/budget（ローリング上限は `audit_log` から再集計）を再評価し、短い expiry の新 intent を返す。古い prepared message を承認後に流用しない（[09 §9.8](09-data-model.md)）。

## 10.5 Control Plane — 緊急停止 / 統制

```
POST /v1/emergency/pause     // { scope: "agent"|"org", target: agent_id? }
POST /v1/emergency/resume    // 同上
GET  /v1/emergency/actions   // 履歴（propagated_at 含む）
```

- pause は backend grant/policy の即時無効化＋オンライン SDK/agent への `ows key revoke` command 配送。**vault 伝播は非同期**で `propagated_at` を追う（即時性の限界、[08 §8.6](08-enterprise-controls.md)）。`operator` 以上が発動可（[08 §8.4](08-enterprise-controls.md)）。
- 進行中 intent は [06 §6.11](06-defi-yield.md) のロック規則で terminal まで扱う。

```
# org 設定（owner/admin）
GET/PATCH /v1/org
PUT       /v1/org/sso              // SAML/OIDC 設定（[08 §8.3]）
PUT       /v1/org/ip-allowlist     // CIDR[]（[08 §8.5]）
GET/POST/PATCH/DELETE /v1/org/users  // メンバー・ロール（owner/admin）
```

## 10.6 Control Plane — 監査 / エクスポート / 課金 / ポジション

```
GET  /v1/audit                         // hash-chain ログ照会（フィルタ: 期間/agent/seller/event_type）
POST /v1/exports                       // CSV/API export ジョブ作成（[07 §7.3]）
GET  /v1/exports/{export_id}           // 進捗・ダウンロード
GET  /v1/tax-export                    // 税/会計エクスポート（JPY 換算付き、[07 §7.4]）
GET  /v1/billing/active-agents?period=YYYY-MM   // active 数（JST 月、[08 §8.8]）
GET  /v1/wallets/{wallet}/position     // Kamino position 詳細（[06 §6.12]）
```

- 監査/エクスポートは `auditor`/`finance` で範囲分離（[07 §7.10](07-audit-compliance.md)）。アクセス自体も監査記録。
- `audit` は改ざん検知のため `seq`/`record_hash` を返し、クライアントが連鎖検証できる（[07 §7.2](07-audit-compliance.md)）。
- 金額は raw integer ＋ JPY 換算の両方（[07 §7.3](07-audit-compliance.md)）。

## 10.7 高レベル SDK ヘルパ

エージェント開発者は低レベル 3 段を直接叩かず、SDK の 1 関数で済ませられる（標準 x402 買い手側）:

```ts
// 402 を受けたリソースを、ポリシー内で自動決済して取得する。
// 内部で: prepare → localSigner.signIntent(intent, policyContext, message) → (yield なら realize 先行) →
//          submit/PAYMENT-SIGNATURE → SDK が seller retry → settlement 報告。
await subly.fetch(url, { method, body });
```

- `localSigner` は `AgentWalletSigner`（[03 §3.3](03-wallet-and-signing.md)）。秘密鍵は SDK プロセス内（OWS vault）に留まり、backend へ送られない。
- `insufficient_yield`/`policy_requires_approval` 等は throw せず**構造化結果**で返し、ループ再試行させない（[04 §4.10](04-policy-engine.md)）。
- premium path（`subly-yield-exact`・Subly facilitator）は別ヘルパ。買い手側標準とインターフェースを揃える（[05 §5.1](05-payments-x402-mpp.md)）。M1 には含めない。

## 10.8 Webhooks / イベント

backend → 顧客システムへの非同期通知（署名付き、再送あり）。

| イベント | 用途 |
|---------|------|
| `payment.settled` / `payment.failed` | 決済確定/失敗（[05](05-payments-x402-mpp.md)） |
| `intent.signature_required` | 非同期署名フロー時（任意） |
| `policy.denied` | ポリシー拒否（[04 §4.10](04-policy-engine.md)） |
| `grant.revoked` / `emergency.paused` | 統制イベント（[08](08-enterprise-controls.md)） |
| `position.needs_baseline_reset` | 会計ベースライン要再設定（[06 §6.9](06-defi-yield.md)） |
| `settlement.unconfirmed` | reconcile 要（[05 §5.12](05-payments-x402-mpp.md)） |

## 10.9 エラー封筒

```jsonc
{
  "error": {
    "code": "policy_per_tx_cap_exceeded",   // [04/05/06] のコード
    "message": "human readable",
    "layer": "A|B|null",                     // ポリシー由来時
    "intent_id": "...",                       // 関連時
    "retriable": false,
    "details": {...}
  }
}
```

HTTP マッピング（要点）:

| HTTP | 例 |
|------|----|
| 400 | `unsupported_payment_requirement`・不正リクエスト |
| 401/403 | 認証/RBAC・IP allowlist 違反 |
| 409 | 冪等競合・active grant 重複 |
| 422 | `policy_*`（上限/allowlist/asset/instruction）・per-tx 上限なし grant・`insufficient_yield`・`budget_illiquid` |
| 202 | `settlement_unconfirmed`（reconcile 中・要再確認。後で `payment.settled` を Webhook） |
| 5xx | facilitator/RPC 障害（`facilitator_settle_failed` 等は本質的に外部要因なので retriable 表示） |

- `policy_requires_approval`/`insufficient_yield`/`budget_illiquid` は**異常ではない正常制御**。SDK は throw でなく結果として扱う（[04 §4.10](04-policy-engine.md)/[06 §6.13](06-defi-yield.md)）。

## 10.10 非カストディ / セキュリティ整合

- **秘密鍵・復号材料を受理する API は存在しない**。`/agents/{id}/wallet` は**公開鍵のみ**登録（[09 §9.3](09-data-model.md)）。署名は常にクライアント signer。
- backend が submit するのは Kamino 操作のみ（fee payer=sponsor）。payment は submit しない（[05 §5.2](05-payments-x402-mpp.md)）。
- Data Plane トークンは grant スコープに封じられ、他 agent/wallet を操作できない。失効は即時（backend）＋オンライン SDK/agent への `ows key revoke` command 配送（[10.5](#105-control-plane--緊急停止--統制)）。
- レート制限（per token / per org）、velocity は [04](04-policy-engine.md) と二重で効かせる。

## 10.11 未解決事項

ここは M1 core API を止めない後続運用の詰め。M1 は SDK/CLI がオンラインで `prepare -> local sign -> submit/report` を行う同期フローに固定する。

1. **署名提出のオンライン性**: ローカル signer がオフライン/別プロセスのとき `signature_required` Webhook ＋ 非同期提出をどう標準化するか。
2. **Webhook 署名/再送**: 署名方式（HMAC/JWS）・再送ポリシー・冪等受信。
3. **API バージョニング/廃止**: `/v1` の後方互換と非互換変更の運用。
4. **承認 UX の詳細**: approval endpoint は定義したが、承認者 quorum、通知、期限切れ UI、承認後の再 prepare 表示を [08](08-enterprise-controls.md) と合わせて詰める。
