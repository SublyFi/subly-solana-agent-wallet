# 02. Architecture

最終更新: 2026-06-28 JST

本書はシステム全体構成・コンポーネント・信頼境界を定める。各論は 03 以降に分割する。

## 2.1 全体像

```text
┌─────────────────────────────────────────────────────────────────┐
│                          Clients                                 │
│  Admin Console (Web)   Agent SDK / MCP   Developer API           │
└───────────────┬──────────────┬───────────────┬──────────────────┘
                │              │               │
                │   wallet-signature / OIDC / API key auth
                ▼              ▼               ▼
┌─────────────────────────────────────────────────────────────────┐
│                        Subly Backend                             │
│                                                                  │
│  API Gateway / Auth ── Policy Engine ── Budget & Yield Ledger    │
│        │                    │                  │                 │
│  Payment Orchestrator (x402 buyer-side payer; MPP adapter later) │
│        │                    │                  │                 │
│  DeFi Orchestrator (Kamino) │           Audit & Tax/Accounting   │
│        │                    │                  │                 │
│  Transaction Builder ── Signer Adapter ── Fee Sponsor            │
└───────┬──────────────────────┬──────────────────────┬───────────┘
        │                      │                       │
        ▼                      ▼                       ▼
   Signer (鍵基盤)       Solana RPC              Kamino SDK/API
   自己保有鍵(ユーザー/顧客) /送信・確認              Vault/運用
        │                      │
        └──────────────► Solana mainnet ◄─────────────┘
                         USDC / Kamino shares
        external:  Seller x402 endpoints / later Stripe MPP endpoints
```

設計原則: **Subly は鍵を持たず、ポリシーと会計と組み立てを持つ。** 署名は自己保有鍵（ユーザー/顧客の鍵基盤）、運用は Kamino、M1 の決済仕様は x402 に委ねる。MPP は後続 adapter。

## 2.2 コンポーネント

| コンポーネント | 責務 | 詳細 |
|--------------|------|------|
| **API Gateway / Auth** | 認証・認可・ロール境界 | wallet-signature（buyer）/ OIDC・SSO（admin）/ API key（dev）/ seller・admin token 分離 |
| **Policy Engine** | per-agent ポリシー評価（上限・allowlist・条件付き＝利回り内か等） | [04](04-policy-engine.md) |
| **Budget & Yield Ledger** | principal_basis・fee debt・spendable yield（チェーン＋`audit_log` から導出する投影。正本は `audit_log`、事前 reservation は持たない、[09 §9.1](09-data-model.md)） | [06](06-defi-yield.md)。raw integer 会計 |
| **Payment Orchestrator** | 402 challenge の parse、買い手側 x402 payer（settlement tx を観測できる Solana x402 seller から対応・facilitator は売り手側）、settle-before-deliver。Pay.sh 優先、MPP は後続 adapter | [05](05-payments-x402-mpp.md) |
| **DeFi Orchestrator** | Kamino deposit/withdraw/swap、position sync | [06](06-defi-yield.md) |
| **Transaction Builder** | canonical Solana tx 組み立て・simulation | technical-design 参照（参考） |
| **Signer Adapter** | `AgentWalletSigner` 抽象。第一にローカル signer / 顧客 KMS-HSM（embedded は後続） | [03](03-wallet-and-signing.md) |
| **Fee Sponsor** | SOL fee payer。USDC fee_debt 換算 | sponsor は fee payer/close 先のみ |
| **Audit & Tax/Accounting** | 監査ログ・CSV/API・税ロット/会計 export | [07](07-audit-compliance.md) |
| **Enterprise Controls** | SSO/SAML・IP allowlist・roles・緊急停止・agent registry・課金カウンタ | [08](08-enterprise-controls.md) |

### 認証の2レイヤー（SSO/OIDC の位置づけ）

「エージェント Wallet に SSO/OIDC はできるか」は、**誰を認証するか**で分けて考える。

- **① 人間のコントロールプレーン（管理コンソール）への認証**: エンプラ管理者・開発者が Subly 管理画面にログインし、エージェント登録・ポリシー設定・**委譲(Grant)の作成/撤回**・監査閲覧を行う。**ログイン手法はティア別**——非エンプラは**既定 Google OAuth**（＋MFA）、エンプラは**SSO/SAML/OIDC＋SCIM**（Okta / Entra ID / Google Workspace、org 単位で SSO 強制可）。詳細 [08 §8.3](08-enterprise-controls.md)。ログイン手法は鍵・署名（OWS 自己保有）と独立で、非カストディ性に影響しない。
- **② エージェントの署名 = SSO ではない**: エージェント（ワークロード）は SSO ログインせず、サービス資格情報＋委譲署名（`AgentWalletSigner`、[03 §3.5](03-wallet-and-signing.md)）で動く。署名は鍵のある場所で行う。
- **OIDC のもう一段**: OIDC は①の人間ログインに加え、ワークロード ID 連携（GitHub Actions OIDC / SPIFFE / IAM Roles Anywhere 等）で「このエージェントがこの委譲を使ってよい」を認可する用途にも使える（将来オプション）。自己保有鍵モデルでは SSO/OIDC は**コントロールプレーンと委譲の認可**を守るものであり、暗号署名そのものを置き換えない。

## 2.3 信頼境界（Actors and Trust）

- **User / Agent Owner**: 自己保有鍵（ローカル signer / 顧客 KMS-HSM）の authority。
- **Agent Signer**: 鍵基盤の server-side / session signer。ポリシーと structured intent を検証してから署名（毎回の人手承認なし）。鍵は鍵基盤内にあり、Subly DB に生の秘密鍵を置かない。
- **Subly Backend**: canonical transaction author、policy/budget verifier、fee sponsor、submitter。**鍵を持たない。**
- **Seller**: M1 は標準 x402 endpoint。Subly 対応は不要。MPP endpoint は後続。
- **鍵の保有者 = ユーザー/顧客**（Kova 型）。鍵はユーザー環境のローカル signer か顧客 KMS-HSM にあり、Subly は受け取らない。メール作成 embedded（Privy/Turnkey）は後続オプション。詳細 [03](03-wallet-and-signing.md)。
- **Kamino**: 運用先 Vault。

重要不変条件: **Subly sponsor は fee payer と一時アカウントの close 先にしかなれない**（token authority / source / destination にはなれない）。送金の authority は鍵基盤側の署名に依存する。
ただし注意（[01 §1.2](01-product-overview.md) と整合）: エージェントの委譲署名を Subly が運用する以上、「Subly が単独で資金を動かせない」は **鍵を直接持たない** という意味であって、**運用上の実質支配が無い** ことを自動的には意味しない。委譲署名の権限は署名ポリシー（上限・allowlist・命令種別）で構造的に制約し、ユーザーが authority を回収できる設計とする（規制整理は [07](07-audit-compliance.md)）。

## 2.4 非カストディ × 自律署名の両立

**鍵管理は Kova 型（自己保有鍵・非カストディ）を第一とする。** 鍵はユーザー/顧客の環境に置き、Subly は秘密鍵を受け取らない。

- **鍵生成・保有**: ローカル signer（CLI/SDK でユーザー環境に生成・暗号化保管）または顧客 KMS-HSM。Subly DB に秘密鍵を置かない。
- **Agent 自動署名権限**: ユーザーが**事前に委譲**した範囲で、対話なしに structured intent を検証して署名。署名は鍵のある場所で実行し、Subly は組み立てと submit のみ。
- 自動署名の範囲は署名ポリシー（上限・allowlist・命令種別）で制約し、逸脱は署名前に拒否。ユーザーは委譲を**いつでも撤回**できる（[03](03-wallet-and-signing.md)）。
- **メール作成 embedded wallet（Privy/Turnkey）は優先度を下げた後続オプション**。利便性は高いが鍵を基盤が預かる構成に近づき非カストディが弱まるため、最初は自己保有鍵を軸にする。

> 注: 「対話なし自律署名」そのものは、誰が鍵を持つかと無関係に §2.3 / [01 §1.2](01-product-overview.md) の規制論点（利用者の関与なく移転）に触れ得る。Kova 型は **Subly が鍵を持たない＝単独移転が物理的に不能**にすることでこの論点を最小化する。残る論点（自律署名の委譲構成）は事前委譲・上限・撤回権・構造的拒否で支える。

## 2.5 技術スタック（暫定）

| 層 | 選定 | 備考 |
|----|------|------|
| 署名 / 鍵 | `AgentWalletSigner` 抽象。**第一に Kova 型 自己保有鍵（非カストディ）** | ローカル signer / 顧客 KMS-HSM。Subly は鍵を受け取らない。メール作成 embedded（Privy/Turnkey）は後続オプション。詳細 [03](03-wallet-and-signing.md) |
| チェーン | **Solana mainnet** | 確定。USDC 建て |
| 運用 | **Kamino**（Vault） | deposit/withdraw/swap |
| 決済 | **x402**（買い手側 payer・settlement tx を観測できる Solana x402 seller から対応・facilitator は売り手側）。Pay.sh 優先、Stripe MPP は後続 adapter | 売り手導入不要。買い手は facilitator を固定しない。M1 は settlement 観測できる seller に限定 |
| Backend | TypeScript / Node（@solana/kit, klend-sdk, x402 v2） | 既存技術設計と整合 |
| DB | PostgreSQL（raw integer 会計・row lock・idempotency） | [09](09-data-model.md) |
| Admin Console | Web（SSO/SAML, roles） | [08](08-enterprise-controls.md) |
| Agent 連携 | SDK ＋ MCP tool | 開発者 wedge |

## 2.6 データ保管・リージョン

- 国内データ保管を差別化とするため、DB・監査ログ・PII は**国内リージョン**に置く。
- **鍵も資金も Subly が保管しない**（鍵は自己保有、資金はオンチェーン/Kamino）。自己保有鍵モデルでは鍵もユーザー/顧客側にあり、顧客 KMS-HSM ティアなら鍵も国内に置ける。よって「Subly が保管するデータ」は ledger・監査・設定・PII に限定でき、これらを国内に置けば国内保管の主張が成立する。Kamino はオンチェーンで外部。この線引きをコンプラ整理（[07](07-audit-compliance.md)）の軸にする。
- メール作成 embedded（Privy/Turnkey）を後続オプションで採用する場合、鍵基盤が海外になり得る点は当該ティア固有の論点として [03](03-wallet-and-signing.md) / [07](07-audit-compliance.md) で扱う。

## 2.7 主要フロー（概要、詳細は各論）

1. **オンボーディング**: 自己保有鍵を生成（CLI/SDK でローカル、または顧客 KMS-HSM）→ agent 登録 → 委譲署名ポリシー設定。（メール作成 embedded は後続オプション）
2. **入金 / 運用**: USDC deposit → Kamino へ → position sync → 残高・利回り可視化。
3. **自律決済**: エージェントが有料 API 呼ぶ → 402 → Policy/Budget 検証 → tx 組み立て → 鍵基盤で署名 → submit → settle → API レスポンス。
   - **利回り払いを選んだ場合（買い手側 x402 の帰結）**: 上記の前に「①必要額の利回りを**ユーザー自身の USDC ATA** へ現金化（Kamino withdraw）→ ②その USDC で標準 x402 を払う」の2段になる。1tx の `subly-yield-exact` 決済はこの経路では使わない。Subly 側に USDC をプールしない（非カストディ維持）。詳細 [05](05-payments-x402-mpp.md) / [06](06-defi-yield.md)。
4. **監査 / 精算**: 全イベントを監査ログ化 → CSV/API・税会計 export。
5. **統制**: 管理者が上限変更・allowlist・緊急停止・active-agent 課金確認。

## 2.8 拡張モデル（capability を増やし続ける設計）

この Wallet が「できること」は継続的に増やせる設計にする。**初期スコープの DeFi は Kamino のみ**。本節は「将来 capability をどう足すか」の拡張モデルを定めるものであって、ここに挙げる Jupiter swap・他 lending・新チェーン等は**実装予定ではなく拡張の手本（将来例）**である。狙いは「後から機能を足すときに作り直しが要らない継ぎ目を最初から持っておく」こと。**OWS のベストプラクティスに沿い、機能追加を「レジストリへの opt-in 登録」に閉じる**。OWS は fork せず、署名コアも改造しない。default-deny を常に保つ（未登録の操作は拒否のまま）。

> 中核原則: **OWS は capability 非依存**（`sign`/`signAndSend`/`signMessage` はポリシーを通ったバイト列に署名するだけで Kamino も Jupiter も知らない）。よって「機能追加」は決して OWS の変更にならず、**(1) adapter が新しい tx を組む ＋ (2) Subly の custom executable がそれを安全と判定する**、の2点に閉じる。

### 新 capability が触る3つのレジストリ

| # | レジストリ | 置き場所 | 将来 capability を足すとき入れるもの（将来例: Jupiter swap） |
|---|---|---|---|
| 1 | **Capability / Adapter** | backend orchestrator（[06](06-defi-yield.md)） | `action_type` ↔ adapter。tx を組み立てる。`action_intents` スパイン＋型別 detail（[09 §9.5](09-data-model.md)）に吸収。露出は同一 `POST /v1/intents` ＋ SDK/MCP（[10](10-api.md)） |
| 2 | **Program / Decoder** | Subly custom executable（`subly-solana-intent-decoder`、[03 §3.11.1](03-wallet-and-signing.md)） | `{program_id → decoder module ＋ constraint schema}`。OWS は Solana を `raw_hex` でしか渡さないため Subly が executable 内でデコード。新 program = decoder module を登録。**未登録 program/instruction は拒否（default-deny）** |
| 3 | **Policy Schema** | Layer A 宣言＋custom executable / Layer B（[04](04-policy-engine.md)） | program 別制約（許可プログラム・min_amount_out・slippage 上限 等）を `policy_config`（OWS `PolicyContext.policy_config`）で表現。declarative を fast pre-filter、executable で stateful |

### OWS ベストプラクティス準拠点

- **署名 IF は capability 非依存**: 新機能で OWS signing を変えない。
- **新チェーン追加は CAIP-2 の作法**: CAIP-2 chain id・derivation path/coin type・address encoding・signing/serialization 挙動を定義するだけで OWS core は不変（[03 §3.9](03-wallet-and-signing.md)）。Solana 先行、multi-chain は同じ作法で後続。
- **custom executable は escape hatch**: 宣言的ルールで足りない制約はここに。**fail-closed・default-deny・版管理**（`version`、`ows policy create` で vault 同期）。
- **access layer は自由**: in-process SDK / CLI / RPC / MCP のどれを足しても、コアセマンティクス（wallet/chain 選択・資格情報・ポリシー強制・エラー伝播・秘密管理）を保てば安全モデルは変わらない。**だから CLI/MCP/SDK の表面追加そのものは設計変更ではない**。

### capability 追加の DoD（新機能ごとに必須＝非カストディの本質コスト）

「API を1本足すだけ」では済まない。盲目署名をしない以上、新 program ごとに以下が必須:

1. **adapter**（tx 組み立て）
2. **decoder module**（program/instruction を解釈し金額・account を抽出）
3. **policy schema ＋ Layer A/B ルール**
4. **golden ＋ mutation テスト**（改ざん tx を fail-closed）
5. **SDK/MCP/（CLI）露出**
6. **mainnet gate**（[03 §3.11.1](03-wallet-and-signing.md) S1 と同じ。登録までは拒否のまま）

各論: DeFi adapter は [06 §6.17](06-defi-yield.md)、decoder レジストリは [03 §3.11.2](03-wallet-and-signing.md)、policy schema は [04 §4.3](04-policy-engine.md)。
