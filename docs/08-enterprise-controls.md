# 08. Enterprise Controls

最終更新: 2026-06-28 JST

本書はエンプラ向け統制（SSO/SAML・ロール・IP allowlist・緊急停止・agent registry・active-agent 課金・セキュリティモード）を定める。認証の基本は [02 §2.2](02-architecture.md)、委譲は [03 §3.5](03-wallet-and-signing.md)/[04 §4.4](04-policy-engine.md)、監査は [07](07-audit-compliance.md)。

## 8.1 役割・スコープ

- エンプラが「**誰が・どのエージェントに・何を許し・いつ止められるか**」を統制する面。
- 課金（per-active-agent、[01 §1.8](01-product-overview.md)）の計測もここで持つ。
- これらは**出す時は本実装**（UI スタブにしない、[01 §1.6](01-product-overview.md)）。ただし**実装順序**はローカル signer・x402 決済の中核（03–05）が先で、M3 に向けて本書の各機能を依存順で並走させる。

## 8.2 組織 / テナントモデル

- 1 エンプラ = 1 **テナント（org）**。データ（監査・設定・agent・position）はテナント単位で分離。
- org に **users（人間・SSO ID）**・**agents**・**grants** を関連付ける。
- **鍵（wallet）は org が保有しない**（非カストディ、[03](03-wallet-and-signing.md)/[07 §7.5](07-audit-compliance.md)）。org は agent に紐づく wallet を**管理対象として関連付ける**（policy・監査・課金のため）だけで、鍵はユーザー/顧客環境にある。
- **1 agent = 1 wallet（keypair）= 1 アクティブ Grant**（[8.7](#87-agent-registry)）。複数 agent が 1 鍵を共有すると per-agent の停止/隔離が暗号的に成立しないため、共有はしない。
- テナント間のデータ越境を禁止。エクスポートも自テナント範囲のみ（[07 §7.3](07-audit-compliance.md)）。

## 8.3 認証（コンソールのログイン手法）

[02 §2.2 認証の2レイヤー](02-architecture.md) に従う。ここは**人間のコントロールプレーン（管理コンソール）への認証**で、SSO は手法の一つ。**ログイン手法は鍵・署名（OWS 自己保有）と独立**で、どの手法を足しても非カストディ性に影響しない（人間を SaaS に認証するだけ）。**メール作成 embedded wallet（[03 §3.6.3](03-wallet-and-signing.md)）＝鍵の話とは別物**。

ティア別にマルチ手法を持つ:

| ティア | ログイン手法 |
|---|---|
| **Developer / Team**（IdP 無し） | **既定 = Google OAuth**（Google アカウントでログイン）。管理権限ロールは **MFA 必須**（Google 2FA、将来 passkey/TOTP 補助）。email OTP / passkey は将来オプション |
| **Business / Enterprise** | **SSO/SAML 2.0 / OIDC ＋ SCIM プロビジョニング**。org 単位で **「SSO 強制」（非 SSO ログイン禁止）** を設定可（エンプラ機能） |

- **対応プロトコル（エンプラ）**: SAML 2.0 / OIDC。IdP は Okta・Entra ID(Azure AD)・Google Workspace 等。**JIT/SCIM プロビジョニング**＋IdP グループ → Subly ロール（[8.4](#84-ロールと権限)）のマッピング。
- **ログイン手法は RBAC と直交**: どの手法で入っても認証後に `org_users` のロールにマップする（[8.4](#84-ロールと権限)）。手法に関わらず Grant 作成/撤回・緊急停止の高権限操作は admin 以上＋MFA。
- **エージェントはログインしない**: agent/ワークロードは Subly Data Plane token（backend 認証）＋ OWS local agent token（ローカル vault 署名）＋委譲署名で動く（[02 §2.2](02-architecture.md)/[03 §3.5](03-wallet-and-signing.md)）。コンソール認証は「人間がどのエージェントにどんな委譲を与えるか」の入口を守る。
- **フェーズ**: M1 は最小管理（Grant/緊急停止）を動かすため **Google OAuth＋MFA** を先に入れる。**SSO/SAML/SCIM ＋ SSO 強制は M3（[11 §11.6 Phase 6](11-implementation-plan.md)）**。
- **将来**: OIDC ワークロード ID でエージェントの委譲利用を認可（[03 §3.5](03-wallet-and-signing.md)）。

## 8.4 ロールと権限（RBAC・最小権限）

| ロール | 権限 |
|-------|------|
| **owner** | org 設定・課金・全権。SSO/IdP 連携設定 |
| **admin** | agent/grant/policy の作成・変更・**撤回**、緊急停止、メンバー管理 |
| **operator** | 既存 policy 範囲での運用操作（停止/再開の発動など）。policy 新規付与は不可 |
| **auditor** | 監査ログ・エクスポートの**読み取り専用**（[07 §7.10](07-audit-compliance.md)） |
| **finance** | 決済明細・税/会計エクスポート |

- **最小権限**: 既定は最小ロール。昇格は owner/admin の承認。
- **Grant 作成/撤回は admin 以上**（[04 §4.4](04-policy-engine.md)）。auditor/finance は変更不可。
- すべてのロール付与/変更も監査（[8.10](#810-管理操作の監査)）。

## 8.5 IP allowlist / ネットワーク制御

- 管理コンソール・管理 API へのアクセスを **org の IP 範囲（CIDR）に制限**できる。
- buyer/agent の決済 API は wallet-signature 認証（[02 §2.2](02-architecture.md)）で、IP allowlist とは別系統（エージェントの実行環境 IP は可変なため必須にしない・任意設定可）。
- 違反アクセスは拒否し監査（[8.10](#810-管理操作の監査)）。

## 8.6 緊急停止（Emergency Pause / Kill Switch）

エンプラが暴走・侵害時に**即座に支払いを止める**面。スコープを選べる（agent と wallet は 1:1、[8.2](#82-組織--テナントモデル)）:

| スコープ | 効果 |
|---------|------|
| agent（= その wallet） | 当該エージェントの委譲(Grant)を即時無効化＋鍵失効。1:1 なので wallet 停止と一致 |
| org | テナント配下の全 agent の自律署名を停止 |

機構（[03 §3.5](03-wallet-and-signing.md)/[04 §4.8](04-policy-engine.md) と一致）:

- backend で Grant/policy を `revoked` にする（Layer B が即拒否）＋ オンライン SDK/agent に **OWS `ows key revoke` command** を配送する（Layer A/vault が拒否）。
- **即時性の限界（正直に明記・2026-06-28 調査で精緻化）**: OWS 自体は `ows key revoke`（API キーファイル削除＝その token で復号不能）もポリシー更新（毎署名時ローカル評価）も**即時**（[03 §3.13 実機調査の確定事項](03-wallet-and-signing.md)）。ただし Subly は OWS local agent token の平文を保持しないため、遅延の正体は OWS 内部ではなく **backend→エージェント環境ローカル vault への revoke command 伝播経路**。エージェントがオンラインで SDK が revoke を受けて実行すれば即時に止まる。残る穴は (1) **オフライン/分断時**の反映遅延、(2) 鍵を memory 抽出済みの悪意エージェント（自己保有鍵共通の限界・Subly は元々鍵を持たない）。backend 側は即時に新規 prepare を止められる。最強の即時停止が要るユースケースは将来の on-chain guard（Squads、[03 §3.10](03-wallet-and-signing.md)）で補う。
- 進行中の Subly submit 操作は [06 §6.11](06-defi-yield.md) のロック規則で terminal まで扱う（事前 reservation は持たない、[09 §9.1](09-data-model.md)）。
- 停止/再開は operator 以上、全イベントを監査。

## 8.7 Agent Registry

- org 配下のエージェント一覧。各 agent: `agent_id`・表示名・所属 org・紐づく wallet・active grant・status（active/paused/revoked）・作成者・最終署名時刻。
- **1 agent = 1 wallet（keypair）= 1 アクティブ Grant**（[8.2](#82-組織--テナントモデル)/[04 §4.4](04-policy-engine.md)）。agent の登録/失効は admin。
- registry は緊急停止（[8.6](#86-緊急停止emergency-pause--kill-switch)）と課金（[8.8](#88-active-agent-課金カウンタ)）の基盤。

## 8.8 active-agent 課金カウンタ

per-active-agent 課金（[01 §1.8](01-product-overview.md)）の計測。

- **「active」の定義（明確化・課金紛争回避）**: ある課金期間（暦月・JST）内に、**有効な Grant を持ち、かつ 1 回以上署名（決済/操作）を行った** agent を active とする。単に登録されただけ（署名ゼロ）は active としない。
- 期間内に複数回稼働しても 1 agent は 1 カウント。
- カウンタは `agent_activity` で `(org, agent_id, billing_period)` 管理。署名イベント（[07 §7.2](07-audit-compliance.md)）から導出し、監査と突合可能にする。
- 請求は active 数 × プラン単価 ＋ 従量（[01 §1.8](01-product-overview.md)）。境界（月末稼働）の扱いは課金期間定義（JST 暦月）に従う。

## 8.9 セキュリティモード

[01 §1.6](01-product-overview.md) の3モード。**standard と customer-managed key は agent 単位**で選べるが、**private deployment は org/インスタンス単位**（専有デプロイのため agent ごとの混在はしない）。

| モード | 鍵 | 配置 | 対象 |
|-------|----|----|------|
| standard | ローカル signer（OWS） | ユーザー/エージェント環境 | 既定・第一実装（[03 §3.6.1](03-wallet-and-signing.md)） |
| customer-managed key | 顧客 KMS-HSM | 顧客の（国内）環境 | Enterprise-Secure・後続（[03 §3.6.2](03-wallet-and-signing.md)） |
| private deployment | 同上 or 顧客指定 | **Subly を顧客環境に専有デプロイ** | 最上位・後続。データ/鍵を完全に顧客内に閉じる |

- standard が launch 構成。customer-managed key と private deployment は後続フェーズ（需要が固まってから、[03 §3.6.2](03-wallet-and-signing.md)）。
- モードにより [07 §7.8](07-audit-compliance.md) のデータ/鍵所在が変わる。

## 8.10 管理操作の監査

- ロール付与/変更、grant 作成/撤回、緊急停止、IP allowlist 変更、SSO 設定変更、エクスポート実行を **`admin action`** として記録（actor=SSO sub・action・target・before/after・ip・time、[07 §7.2](07-audit-compliance.md)）。
- 監査ログ自体へのアクセスも記録（[07 §7.10](07-audit-compliance.md)）。

## 8.11 データモデル（最小）

```text
orgs:
  org_id, name, sso_config(saml/oidc), ip_allowlist(cidr[]),
  default_security_mode, plan, status

org_users:
  org_id, user_sub(SSO), email, roles(owner/admin/operator/auditor/finance),
  status, created_at

agents:
  agent_id, org_id, display_name, wallet, active_grant_id,
  security_mode, status(active/paused/revoked),
  created_by, last_signed_at

agent_activity:               -- 課金
  org_id, agent_id, billing_period(JST月), first_active_at,
  signed_count, billable(bool)

emergency_actions:
  action_id, org_id, scope(agent/org), target,
  action(pause/resume), actor_sub, reason, created_at, propagated_at

admin_audit:                  -- [07] へ流す
  audit_id, org_id, actor_sub, action, target,
  before_json, after_json, ip, created_at
```

（grant/policy 本体は [04 §4.9](04-policy-engine.md)、position は [06 §6.12](06-defi-yield.md)、最終統合は [09](09-data-model.md)。）

## 8.12 未解決事項

すべて M3/運用 gate。M1 の署名・x402 direct payment には混ぜない。

1. **緊急停止の伝播 SLA**: 自己保有鍵 vault への失効伝播の遅延上限と、オフライン vault の扱い（[04 §4.12 #6](04-policy-engine.md)/[03 §3.13](03-wallet-and-signing.md) の PoC）。on-chain guard（Squads）併用の要否。
2. **active 定義の合意**: 「署名 1 回以上」で課金が顧客に受容されるか、別定義（grant 有効のみ等）が要るか。営業/契約と擦り合わせ。
3. **SSO エッジ**: IdP 障害時のブレークグラス、SCIM 連携の要否。
4. **private deployment の運用**: アップデート配布・監視・サポート境界（顧客環境専有時）。
5. **operator と admin の境界**: 停止発動は operator 可だが policy 付与は不可、の粒度が実運用に合うか。
