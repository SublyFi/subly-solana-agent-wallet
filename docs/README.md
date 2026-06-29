# Subly 設計資料

最終更新: 2026-06-28 JST

このディレクトリ（`docs/` 直下）の `01`–`11` が、Pivot 後の **Subly = 日本企業向け 非カストディ Solana AI エージェント Wallet** の実装正本。
`docs/subly/` は Pivot 前の参考・事業資料であり、実装時は参照しない。例外は [06](06-defi-yield.md) が明示的に参照する Kamino 実測メモだけで、その場合も `01`–`11` の方針が常に優先する。

## プロダクト一行説明

> 鍵をユーザー自身が持つ、非カストディな Solana の AI エージェント Wallet。
> エージェントが x402 の有料 API・サービスを自律決済でき、ポリシー・監査・税会計・DeFi 運用（利回り払いオプション）を国内コンプラレビュー前提で提供する。
> （メールアドレスだけで作る embedded wallet は便利だが非カストディ性が弱まるため、当面は優先度を下げた後続オプション）

## 確定している主要決定（2026-06-28）

| # | 決定 | 理由 |
|---|------|------|
| 1 | **プロダクトとしての Wallet を作る**（invisible layer ではない） | 顧客口座とスイッチングコストという堀はWalletにしか溜まらない |
| 2 | **非カストディを目指す**。Subly は鍵を保管しない | 製品スタンス＋規制デリスク。ただし「鍵を持たない」≠「交換業に当たらない」は自動成立しない（委譲署名の運用＝実質支配と見られ得る）。要法的意見 |
| 3 | **Signer = `AgentWalletSigner` 抽象。第一に Kova 型の自己保有鍵（非カストディ・OWS 採用）**。**最初はローカル signer のみ実装**。顧客 KMS-HSM（国内保管）と Squads は後続フェーズ、メール作成 embedded（Privy/Turnkey）は後続オプション | 鍵を Subly が持たず署名も Subly 側で実行しない＝「単独取引実行不能」で非カストディが最強（Kova と同型・先行例）。鍵層は OWS 標準を再利用し独自実装を最小化。詳細 [03](03-wallet-and-signing.md) |
| 4 | **Solana（確信犯的な逆張り）** | EVM+JPYC は競合密集、Solana は空き。国内エンプラのSolana採用の先行指標あり |
| 5 | **M1 は標準 x402 買い手側 payer に固定。Subly は純粋な x402 buyer で facilitator を設定しない（facilitator は売り手側、買い手は `accepts[]` に従う）。** ターゲット優先順: settlement tx を観測できる標準 Solana x402 seller → **Pay.sh** → Stripe MPP（後続 adapter） | 売り手にSubly導入を営業する二面GTMを回避。実機確認は x402 本番導入済みの実在 Solana 売り手（例: Nansen＝USDC on Solana・facilitator PayAI・gasless）で行い、facilitator（PayAI/Coinbase CDP 等）は売り手側の都合で買い手は依存しない。M1 で会計確定できる対象は x402 v2 `PAYMENT-RESPONSE`（または legacy `X-PAYMENT-RESPONSE` 相当）から settlement tx を観測できる seller に限る。**Pay.sh**（Solana Foundation×Google Cloud の Solana x402 ゲートウェイ）は x402 経路にそのまま乗り Solana ネイティブのため **MPP より優先**。MPP は rail が異なるため [05 §5.10.2](05-payments-x402-mpp.md) の adapter として後で実装。`subly-yield-exact` は premium path に温存 |
| 6 | **yield 払いは「オプション」**、本体ビジネスではない | 利回りユニットエコノミクスが弱いため。会話オプションとして提示 |
| 7 | **出す機能は最初から本番品質。ただし M1/M2/M3 の縦スライス順に出す**（Claude Code で構築） | モックで安全境界をごまかさない一方、x402 direct payment（M1）→ yield（M2）→ enterprise controls（M3）に依存順で分け、未検証の外部仕様を抱えたまま全機能を同時に作らない |
| 8 | **流通 = SMBC日興証券アクセラ** | エンプラ信頼と購買接点。コンプラ主張は実体を伴わせる |

## 堀（moat）の考え方

Wallet を作ったこと自体は堀ではない（UXは模倣可能）。堀は Wallet が**溜め込むもの**、優先順：
1. **規制の先行（時間の堀）** — 非カストディ＋国内保管＋監査証跡を設計段階から満たす
2. **スイッチングコスト** — ポリシー・会計連携・監査履歴を配線したら剥がせない
3. **Solana×国内エンプラ関係の先取り** — レーンが空いているうちに
4. **yield 支出統制の実装** — 模倣困難だが「ビタミン」。単独では堀にならない

## 設計資料の構成

| ドキュメント | 内容 | 状態 |
|------|------|------|
| [01-product-overview.md](01-product-overview.md) | 製品定義・ペルソナ・スコープ・Non-goals・課金 | ✅ 実装ベースライン |
| [02-architecture.md](02-architecture.md) | システム全体構成・コンポーネント・信頼境界 | ✅ 実装ベースライン |
| [03-wallet-and-signing.md](03-wallet-and-signing.md) | 自己保有鍵(Kova型)・`AgentWalletSigner`抽象・自律署名/委譲・intent検証・KMS/ローカル/embedded | ✅ 実装ベースライン |
| [04-policy-engine.md](04-policy-engine.md) | 二層ポリシー(OWS custom executable＋backend)・上限・allowlist・利回り内条件・Grant・会計整合 | ✅ 実装ベースライン |
| [05-payments-x402-mpp.md](05-payments-x402-mpp.md) | 買い手側 x402(SVM exact) payer（settlement tx を観測できる Solana x402 seller から対応・facilitator は売り手側）・Pay.sh 優先・後続 MPP adapter・部分署名・settle-before-deliver・利回り統合・二重払い防止 | ✅ 実装ベースライン |
| [06-defi-yield.md](06-defi-yield.md) | Kamino会計(raw integer)・spendable_yield式・元本保護不変条件(事前reservationなし)・yield_realize・流動性ゲート・position sync・ローリング窓 | ✅ M2 実装ベースライン |
| [07-audit-compliance.md](07-audit-compliance.md) | 監査ログ(hash-chain)・CSV/API/税会計export・**カストディ非該当の整理**・改正資金決済法(2026-06)/金商法移管(2027)・国内保管・AML | ✅ 実装ベースライン |
| [08-enterprise-controls.md](08-enterprise-controls.md) | テナント・SSO/SAML/OIDC・RBAC・IP allowlist・緊急停止・agent registry・active-agent課金・セキュリティモード | ✅ M3 実装ベースライン |
| [09-data-model.md](09-data-model.md) | 正規化統合スキーマ・**DB 正本は audit_log のみ(イベントソーシング)**・派生値は投影キャッシュ・action_intents スパイン・audit hash-chain・テナント分離・章別対応表 | ✅ 実装ベースライン |
| [10-api.md](10-api.md) | 2認証プレーン(Control/Data)・intent prepare→sign→settle 3段・委譲/ポリシー/緊急停止/監査/課金 API・SDK ヘルパ・Webhook・エラー封筒・非カストディ整合 | ✅ 実装ベースライン |
| [11-implementation-plan.md](11-implementation-plan.md) | 実装順序・依存グラフ・front-load spike(S1–S5)・並走トラック(法務/顧客/インフラ)・デモ M1–M3・フェーズ別 DoD・リスクレジスタ | ✅ 実装順序の正本 |

## 実装開始時に読む順番

1. [11-implementation-plan.md](11-implementation-plan.md): Phase 0 から順に着手する。M1 gate を飛ばさない。
2. [09-data-model.md](09-data-model.md) と [10-api.md](10-api.md): DB/API の骨格を先に固定する。
3. [03-wallet-and-signing.md](03-wallet-and-signing.md) / [04-policy-engine.md](04-policy-engine.md) / [05-payments-x402-mpp.md](05-payments-x402-mpp.md): M1 の署名・ポリシー・x402 payment を縦に通す。
4. [07-audit-compliance.md](07-audit-compliance.md): 監査ログと規制姿勢ペーパーを Phase 0/5 の gate として並走する。
5. [06-defi-yield.md](06-defi-yield.md) と [08-enterprise-controls.md](08-enterprise-controls.md): M2/M3。M1 に混ぜない。

## 実装前に潰すゲートと商談中に追うリスク

- **ステーブルコイン**: **USDC-on-Solana 建てで進めることを確定**（JPYC は Solana 未発行で、顧客も JPYC 必須ではないため当面非対応で問題なし）。ただし商談で「JPYC 必須」要望が出たら設計を再検討する（監視継続のみ。当初のブロッカー扱いから格下げ）。
- **M1 実装ゲート**: (1) OWS custom executable 内の Solana raw transaction decoder、(2) x402 facilitator settlement tx の取得/突合、(3) ローカル signer の復号材料配置、(4) 規制姿勢ペーパーの初版、を Phase 0 で確認する。これらが未完了なら mainnet 自律決済には進めない。
- **タイミングと体力**: Solana×国内エンプラは強い先行指標だが pre-revenue。収益化までの runway。
