# 01. Product Overview

最終更新: 2026-06-28 JST

## 1.1 製品定義

Subly は **日本企業向けの非カストディ Solana AI エージェント Wallet** である。

AI エージェントに「財布」を持たせ、まず x402 の標準決済プロトコルで有料 API・サービスを自律決済させる。Subly は純粋な x402 buyer で facilitator を設定せず（facilitator は売り手側）、M1 では **settlement tx を観測できる Solana x402 seller** から対応する。ターゲット優先順は 標準 Solana x402 →（Solana Foundation×Google Cloud の x402 ゲートウェイ）**Pay.sh** → Stripe MPP（後続 adapter）。
人間の開発者・企業管理者は、エージェントごとの支出ポリシー・監査証跡・税会計エクスポート・DeFi 運用（Kamino）を、国内コンプライアンスレビューを前提に一元管理する。

Subly が **作るもの** と **作らないもの** を明確に分ける。

- **作る（Subly の責務）**: Wallet プロダクト（口座・UI・ブランド）、ポリシーエンジン、監査・税会計、x402 買い手側 payer、後続の MPP adapter、DeFi orchestration、yield-budget 会計、国内コンプラ整理。
- **作らない（外部に委ねる）**: 暗号鍵の保管（→ **鍵はユーザー/顧客が自己保有**。Subly は受け取らない）、決済プロトコル仕様（→ x402 / MPP を再定義しない）、DeFi の運用ロジック（→ Kamino）。

スローガン: **"Subly holds the policy, never the keys."**（鍵はユーザー側、Subly はその上の支出統制・運用・コンプラを持つ）

### 鍵管理の基本方針（2026-06-28 更新: Kova 寄りに変更）

第一に **Kova 型の純非カストディ＝鍵をユーザー/顧客の環境に置き、Subly は秘密鍵を一切受け取らない** モデルで設計する。署名は鍵のある場所（ローカル signer / 顧客の KMS・HSM）で行い、Subly は canonical transaction を組み立てて署名要求を送り、署名済み tx を submit するだけ。これにより「Subly は単独で資金を動かせない」を**構造的に**満たし、非カストディの法的ポジションが最も強くなる（[Kova と同型](07-audit-compliance.md)）。

**「メールアドレスだけで作る embedded wallet（Privy 等）」は便利だが優先度を下げる。** メール作成型は利便性が高い一方、鍵基盤が鍵を預かる構成に近づき非カストディの主張が弱くなる。当面は後続のオプション扱いとし、最初は自己保有鍵モデルを軸にする。詳細・ティアは [03-wallet-and-signing.md](03-wallet-and-signing.md)。

## 1.2 なぜ非カストディか

非カストディ（Subly が鍵を一切保管しない）は、製品スタンスであり規制戦略でもある。

- 鍵はユーザー/顧客環境のローカル signer（第一実装）または顧客 KMS-HSM（後続）に置き、ユーザー/エージェントが authority を持つ。メール作成 embedded wallet は利便性重視の後続オプションとして [03-wallet-and-signing.md](03-wallet-and-signing.md) で分離する。
- Subly は canonical transaction の組み立て・ポリシー検証・fee sponsor・submit を行うが、**鍵は持たない**。

日本のカストディ判定（資金決済法 第2条第7項第4号）は「**利用者の関与なく、単独で利用者の暗号資産を移転し得る秘密鍵を保有するか**」で実質判断される。**鍵をユーザー側に置く Kova 型なら Subly はそもそも秘密鍵を保有せず、単独移転が物理的に不能**＝非カストディの carve-out（秘密鍵を保有しない／一部しか持たない）に最も近い。これが Kova 寄りに振る最大の理由。

**ただし断定しない**: 「鍵を保管しない」ことは「該当しない」ことを**自動的には意味しない**。エージェントが**ユーザーの対話なしに**資金を動かす（自律署名）構造そのものは、誰が鍵を持つかと無関係に「利用者の関与なく移転」に触れ得る。よって非該当性は、(1) 鍵をユーザー/顧客が保有し Subly が受け取らない、(2) ユーザーが事前委譲・上限・**いつでも撤回**でき、(3) 上限超の署名を構造的に拒否する、という設計で支え、最終的に**法的意見を取る前提**とする。具体化は [07-audit-compliance.md](07-audit-compliance.md)。改正資金決済法は 2026-06-01 施行。

## 1.3 ターゲット・ペルソナ

| ペルソナ | 役割 | 価値 |
|---------|------|------|
| **エンプラ開発者** | エージェントに決済機能を組み込む | SDK/CLI・自己保有鍵・x402 即対応・テスト容易 |
| **エンプラ管理者 / 財務** | 支出統制・監査・経費精算 | per-agent ポリシー・監査ログ・税会計 export・緊急停止 |
| **情シス / セキュリティ** | データ保管・アクセス制御 | 国内データ保管・**鍵を自社で保有**・SSO/SAML・IP allowlist |
| **個人・本気ビルダー** | 自分のエージェントに財布 | 無料開始・自己保有鍵・利回り払いオプション |

一次ターゲットは **SMBC日興アクセラ経由の国内エンプラ**。開発者は CLI/SDK・自己保有鍵の wedge で獲得し、有償化はエンプラのper-agent課金で行う。Kova 寄りの自己保有鍵モデルは CLI/SDK 中心の開発者層と相性が良い（メール作成の手軽さは後続オプション）。

## 1.4 中核ユースケース

1. **エージェントが有料 API を自律決済**: M1 は x402 の 402 に対し、Subly がポリシー検証のうえ USDC で支払い、API レスポンスを返す。MPP は x402 と同じ rail と見なさず、後続 adapter とする。
2. **DeFi 運用**: 預けた USDC を Kamino で運用。残高・利回りを可視化。
3. **利回り払い（オプション / M2）**: エージェントとの会話の中で「元本を減らさず利回り余力で払う」選択肢を提示。買い手側で標準 x402 を使う本構成では、これは **①利回りをユーザー自身の USDC ATA へ現金化 → ②標準 x402 で支払う** の2段で実現する（`subly-yield-exact` の「Kamino redeem＋seller transfer を1tx」決済はこの経路では使えない）。現金化先は必ず**ユーザー自身の ATA** とし、Subly 側バッファにプールしない（プール＝Payer Pool は当面 Non-goals）。したがって差別化は“1tx の魔法”ではなく **元本保護の会計と支出統制** にある。詳細は [05-payments-x402-mpp.md](05-payments-x402-mpp.md) / [06-defi-yield.md](06-defi-yield.md)。
4. **支出統制**: per-agent の上限（per-tx / 日 / 週 / 月）、seller allowlist、利回り内かどうか等の条件付きポリシー。
5. **監査・税会計**: 全決済の監査ログ・CSV/API export・税ロット/会計 export。

## 1.5 差別化（vs 競合）

| 競合 | Subly の差別化 |
|------|---------------|
| Kova / Komlock（EVM+JPYC・ローカル鍵非カストディ・国内先行） | 鍵管理思想は同型（自己保有・非カストディ）。差別化は **Solana**・**yield 支出統制（運用と決済の統合）**・**国内コンプラ/税会計**・DeFi(Kamino)統合 |
| Circle / Crossmint / Coinbase CDP（海外・ライセンス前提のカストディ寄り自律署名） | **非カストディ（鍵を預からない）**・**国内データ保管/コンプラ/税会計**・Solana DeFi 統合 |
| Fireblocks（エンプラcustody） | 軽量・非カストディ・Solana特化・利回り統制 |
| Privy / Turnkey（署名基盤） | **競合でなく土台**（後続のメール作成オプション用）。この上にプロダクトを載せる |

## 1.6 スコープ（本番品質の縦スライス）

モックで安全境界をごまかさず、出す機能は最初から本番品質で実装する。ただし実装順は [11](11-implementation-plan.md) の M1/M2/M3 に分ける。M1 は「非カストディ自律 x402 決済」の縦スライスに固定し、yield・MPP・enterprise secure はその後に積む。

**M1 中核（最初に本番品質で出す）**
- 自己保有鍵（ローカル signer）の非カストディ Wallet（Solana）＋ ポリシー下の自律署名（[03](03-wallet-and-signing.md)）
  - 顧客 KMS-HSM、メール作成 embedded wallet（Privy 等）は後続オプション。最初はローカル signer のみ。
- per-agent ポリシーエンジン＋署名 intent 検証
- 標準 x402 買い手側 payer
- 監査イベント記録（hash-chain の DB 制約は Phase 0、CSV/API export は M3 で強化）

**M2 以降**
- Kamino deposit / withdraw / swap ＋ yield-budget 会計
- yield-funded autopay（オプション）
- 決済ターゲット拡大: settlement tx を観測できる Solana x402 seller の拡大 → **Pay.sh**（優先）→ Stripe MPP adapter（Pay.sh の後）
- 監査ログ CSV/API export＋税会計 export

**M3 エンプラ統制（本実装、UIスタブにしない）**
- SSO/SAML、IP allowlist、admin roles、緊急停止（emergency pause）
- agent registry と active-agent 課金カウンタ
- セキュリティモード（標準 signer / 顧客管理 KMS-HSM / プライベートデプロイ）

## 1.7 Non-goals（当面やらない）

- Subly 独自のオンチェーンプログラム / 独自 Vault の新規作成（Kamino を統合）。
- カストディ / Payer Pool / 立替決済（規制クリアまで封印）。
- M1 での MPP 対応・customer-managed KMS-HSM・private deployment・embedded wallet。
- JPYC 対応・マルチチェーン（Solana に集中。JPYC-on-Solana が出たら再検討）。
- 完全匿名決済 / mixer 的プライバシー（"commercial privacy with auditability" の範囲に留める）。
- 汎用 Phantom 的コンシューマ Wallet（エージェント spending に特化）。

## 1.8 課金モデル（要約）

**収益の本体はエンプラの per-active-agent サブスクリプションと、高度なセキュリティ/監査/税機能。** yield 払いや swap などの従量課金は**流通（無料wedge）用であって収益エンジンではない** ― 特にマイクロ決済の bps は弱く、本体にしてはいけない。最初の顧客向けデモから「per-agent 課金＋セキュリティ/監査/税」を収益ストーリーの中心に置く。

詳細は idea-context の Business Model Update を参照。

- **Developer**: 0 円/月 ＋ 従量（yield 払い 10-20%、swap 10-30bps、fee は pass-through）
- **Team**: 9,800-29,800 円/月 ＋ active-agent 課金 ＋ 従量
- **Business**: 100,000-300,000 円/月 ＋ active-agent 課金 ＋ 従量
- **Enterprise Secure**: 500,000 円〜/月 ＋ active-agent 課金 ＋ setup fee（顧客管理鍵・プライベートデプロイ・SSO等）

開発者従量は流通用、収益の本体は **エンプラの per-active-agent サブスク＋高度なセキュリティ/監査/税機能**。
