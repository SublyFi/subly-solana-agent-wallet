# 11. Implementation Plan

最終更新: 2026-06-28 JST

本書は 01–10 の設計を**どの順序で・何を先に検証して**作るかを定める。方針は [README](README.md)：**出す機能は最初から本番品質（モックで安全境界をごまかさない）**、**ローカル signer 先行（非カストディ・OWS、決定#3）**、**M1 は買い手側 x402 に固定（決定#5）**、**利回りは M2 オプション（決定#6）**、**流通＝SMBC日興アクセラ（決定#8）**。

> 「モックなし」と「フェーズ分け」は両立する。フェーズは**機能の作り込み順（依存順）**であって、各フェーズの成果物はスタブではなく本番実装。商談で見せられる**縦の薄いスライス**を早期に通し、その後で横（堅牢性・統制・モード）を深める。

## 11.1 実装原則

1. **依存順**: 鍵を持たない署名コア（[03](03-wallet-and-signing.md)）→ ポリシー（[04](04-policy-engine.md)）→ 決済（[05](05-payments-x402-mpp.md)）→ 利回り（[06](06-defi-yield.md)）→ 監査/統制（[07](07-audit-compliance.md)/[08](08-enterprise-controls.md)）。データ（[09](09-data-model.md)）と API（[10](10-api.md)）は全フェーズの土台/接面として並走。
2. **監査は記録と仕上げを分離**: hash-chain 追記台帳の DB 制約（`audit_sequences`・append-only・record hash 連鎖）は Phase 0 で入れ、監査*イベントの記録*（署名・ポリシー判定・決済を `audit_log` へ）は Phase 1 から常時行う（[09 §9.9](09-data-model.md)）。Phase 5 はその上の **改ざん検知の検証 UI・export・税/会計・規制姿勢ペーパー**の仕上げ。「常に監査記録を満たす（hash-chain で追記）」と「Phase 5 で検証/export を作り込む」は矛盾しない。
3. **リスクの前倒し**: 設計の前提を崩し得る**未検証点（spike）を最初に潰す**（[11.3](#113-front-load-する技術-spike先に潰す前提)）。ここで前提が崩れたら設計に差し戻す。
4. **縦スライス優先**: 商談デモ（[11.5](#115-デモマイルストーンアクセラ商談)）に必要な end-to-end を最短で通し、後から深掘り。
5. **法務トラックは Day 1 から並走**: カストディ非該当・自律署名の整理（[07 §7.11](07-audit-compliance.md)）は**コードでなく事業をゲートする**。早期に弁護士確認を開始（[11.4](#114-並走トラック)）。
6. **本番グレードを最初から**: 国内リージョン・raw integer 会計・監査記録（hash-chain 追記台帳の DB 制約は Phase 0 から、[09 §9.9](09-data-model.md)）・非カストディ不変条件は最初の実装から守る（後付けにしない）。その上の改ざん検知の検証 UI・export など監査の作り込みは Phase 5（原則 2）。

## 11.2 依存グラフ

```text
[Phase 0 基盤/Spike] ── データモデル(09)・2プレーン認証骨格(10)・国内インフラ・
        │                OWS/Layer A decoder・facilitator 互換・署名runtime profile
        ▼
[Phase 1 署名コア(03)] ローカル signer(OWS)・AgentWalletSigner・intent 検証・sponsor feePayer
        │
        ▼
[Phase 2 ポリシー/委譲(04 + 08 一部)] Grant・signing_policies・Layer A/B・SSO ゲート委譲
        │
        ├────────────► [Phase 3 決済 x402 買い手側(05)] direct x402 prepare→sign→settle・reconcile  ── M1 デモ
        │                        │
        │                        ▼
        │               [Phase 4 利回り(06)] Kamino deposit/withdraw/swap・spendable_yield・
        │                        │            yield_realize→pay（差別化オプション）        ── M2 デモ
        ▼                        ▼
[Phase 5 監査/コンプラ(07)] 改ざん検知の検証/運用・CSV/税 export・規制姿勢ペーパー  ←（法務トラック）
        │                    （hash-chain 追記台帳の DB 制約は Phase 0 で導入済み）
        ▼
[Phase 6 エンプラ統制(08)] SSO/SAML 本実装・RBAC・IP allowlist・緊急停止・registry・課金・モード
        ▼
[Phase 7 仕上げ(10)] SDK ヘルパ・Webhook・ハードニング・対応 facilitator 拡大            ── GA
```

## 11.3 front-load する技術 spike（先に潰す前提）

各 spike は設計の前提を検証する。**失敗時の代替**まで決めておく（設計の各 §4.12/§5.14/§6.15 と対応）。

| # | spike | 検証すること | 失敗時の代替 |
|---|-------|------------|------------|
| S1 | **OWS Layer A / Solana decoder + sidecar**（[04 §4.12 #1](04-policy-engine.md)/[03 §3.11.1](03-wallet-and-signing.md)） | custom executable で per-tx 上限・命令 allowlist・intent 一致・静的 allowlist・feePayer を強制可（復号前・fail-closed）であることを実装で確認する。**Solana raw_hex decoder と `SublyPolicyContext` sidecar 入力契約は M1 mainnet gate** | デコーダ/sidecar 実装が難航すれば mainnet 自律署名を延期。一部を Layer B に寄せる場合は残余リスクを 07 に明記し、上限を極小化 |
| S2 | **Layer A 同期/撤回の即時性**（[04 §4.12 #6](04-policy-engine.md)/[08 §8.6](08-enterprise-controls.md)）→ **✅ OWS 内即時（2026-06-28 調査）** | OWS の revoke/ポリシー更新はローカルで即時。Subly は OWS local agent token を保持しないため、backend grant 無効化＋オンライン SDK/agent への revoke command 配送に分ける。**残作業＝backend→ローカル vault の伝播チャネル実装・オフライン/分断時の扱い・SLA 確定** | 即時停止が要る顧客は将来の on-chain guard（Squads、[03 §3.10](03-wallet-and-signing.md)）を提示。SLA を契約で明示 |
| S3 | **Kamino mainnet probe**（[06 §6.15](06-defi-yield.md)） | 対象 vault の exchange rate 挙動・`withdrawalPenalty`・即時流動性容量・net-exact redeem 量・raw 会計の一致。**M2 gate** | 即時流動性が不足する vault は除外。利回り払いは「即時 redeem 可能 vault のみ」に限定 |
| S4 | **x402 settlement 観測互換**（[05 §5.14 #4](05-payments-x402-mpp.md)）。**方針＝Solana x402 対応 seller へ広く対応**（facilitator は売り手側、買い手は固定しない） | **x402 本番導入済みの実在 Solana 売り手で実機確認**（例: Nansen＝USDC on Solana・facilitator PayAI・gasless・無料 settlement 枠あり）。402 の `accepts[]`・部分署名＋feePayer・`settlement_tx_signature`（x402 v2 `PAYMENT-RESPONSE`、または legacy `X-PAYMENT-RESPONSE` 相当）取得経路を確認。Pay.sh 前段サービスも同様に。**M1 gate** | client-fee-payer のみの売り手は後回し。settlement tx が観測できない seller は M1 対象外 |
| S5 | **sponsor feePayer 提出**（[03 §3.11](03-wallet-and-signing.md)/[06 §6.5](06-defi-yield.md)） | Subly sponsor が Kamino 操作の fee payer として共署名・submit できる・fee_debt 会計が合う | — （Solana の partial-sign + fee payer は標準機能。リスク低） |

> S1/S2 は仕様上の方向性は確認済みだが、**実装で合格するまで mainnet gate** として扱う。特に S1 の Solana decoder と S4 の settlement tx 取得は、M1 の安全性と会計確定を直接支えるため、未完了なら mainnet 自律決済へ進まない。残る最大の**事業**リスクは **#1 カストディの法的確認**（[7.5](07-audit-compliance.md)）。

## 11.4 並走トラック（全フェーズ横断）

| トラック | 内容 | 開始 |
|---------|------|------|
| **法務/コンプラ** | カストディ非該当・自律署名・仲介業該当性・税の弁護士確認 → 規制姿勢ペーパー（[07 §7.11](07-audit-compliance.md)）。**事業ゲート**。SMBC日興の法務リソース活用（[README](README.md)） | Day 1 |
| **顧客ディスカバリ** | 「USDC 建てで受容可か / JPYC 必須か」を全商談で確認（[README](README.md) のステーブルコインギャップ）。利回り払い需要・必要セキュリティモードの確認 | Day 1 |
| **インフラ/セキュリティ** | 国内リージョン（[07 §7.8](07-audit-compliance.md)）・秘密管理・OWS 鍵分離・監査 append-only の DB 権限 | Phase 0 |
| **データ国内保管/監査健全性** | hash-chain 実装方式（[07 §7.12 #2](07-audit-compliance.md)）・保持期間・パーティション（[09 §9.15 #1](09-data-model.md)） | Phase 0→5 |

## 11.5 デモマイルストーン（アクセラ商談）

商談は「Wallet を作ってデモを見せられる状態」が要件（[README](README.md)）。縦スライスを段階提示する。

- **M1（最小デモ＝非カストディ自律 x402 direct 決済）**: ローカル signer で鍵を持つエージェントが、Grant のポリシー範囲内で x402 の有料 API を**人手承認なしに自律決済**し、**Subly は鍵を持たない**ことと**ポリシー違反は署名拒否**されることを見せる。監査ログに証跡が残る。yield_realize / MPP / KMS-HSM は含めない。= Phase 0–3 ＋ 08 の Grant/緊急停止の最小。**これが商談の主役**。
- **M2（差別化＝利回り払い）**: 預けた USDC の**利回り余力で払い、元本は減らさない**会計を見せる（[01 §1.4](01-product-overview.md)）。= ＋ Phase 4。
- **M3（エンプラ統制）**: SSO/SAML ログイン・RBAC・緊急停止の即時性・監査/税エクスポート・国内保管・規制姿勢ペーパーを見せる。= ＋ Phase 5–6。情シス/法務向け。
- **GA**: SDK・Webhook・複数 facilitator・customer-managed key モード（[08 §8.9](08-enterprise-controls.md)）。

## 11.6 フェーズ別 成果物と完了条件（DoD）

各フェーズの DoD は「本番品質で動く」こと（スタブ不可）。非カストディ不変条件・raw integer・監査記録を常に満たす。

### Phase 0 — 基盤 / Gate
- **成果物**: [09](09-data-model.md) スキーマの migration（国内 PostgreSQL）、[10](10-api.md) 2プレーン認証骨格、Solana RPC 構成（Subly sponsor は M2 Kamino 操作用で、M1 payment では使わない）、S1/S2/S4/S5 gate レポート、M2 用 S3 probe 計画。
- **DoD**: S1/S2/S4/S5 が M1 の設計前提と整合（崩れたら設計に差し戻し）。テナント分離・append-only 監査の DB 制約が効く。`audit_log` / `audit_sequences`（DB の唯一の正本）を含む migration があり、`approval_requests` 等の working state と `spend_counters` 等の投影 cache は audit_log から再構築可能（事前 `reservations` テーブルは持たない、[09 §9.1](09-data-model.md)）。

### Phase 1 — 署名コア（[03](03-wallet-and-signing.md)）
- **成果物**: `AgentWalletSigner` ローカル signer（OWS）、key lifecycle、canonical message 組み立て、`subly-solana-intent-decoder`、`SublyPolicyContext` sidecar 入力契約、intent decode/突合（盲目署名拒否）、sponsor feePayer 提出。
- **DoD**: Subly が鍵を保持しないこと、intent 不一致/上限超で**署名が拒否**されること、`getPrivateKey` が存在しないことをテストで実証。decoder の改ざん tx テスト（amount/seller/fee payer/mint/extra transfer/ALT/expired/unknown instruction）が fail-closed。

### Phase 2 — ポリシー / 委譲（[04](04-policy-engine.md) ＋ [08](08-enterprise-controls.md) 一部）
- **成果物**: Grant/signing_policies（版管理）、Layer B（ローリング上限は `audit_log` 投影で評価・velocity・動的 allowlist・利回り判定）、Layer A（spike 結果の範囲で vault 強制）、SSO ゲートの Grant 作成（admin）、Subly submit 操作の `(wallet)` 直列化（[06 §6.11](06-defi-yield.md)）。
- **DoD**: per-tx 上限なし Grant が作れない、両層を通った時のみ署名、失効が backend grant 無効化＋オンライン SDK/agent への `ows key revoke` command 配送の双方で効く。

### Phase 3 — 決済 x402 買い手側（[05](05-payments-x402-mpp.md)）— **M1**
- **成果物**: direct x402 `prepare→sign→settlement` 3段、402 parse、実在 Solana x402 売り手との連携（例: Nansen。settlement tx を観測できる Solana x402 売り手から対応拡大）、settle-before-deliver、二重払い防止（payload 再送）、on-chain reconcile worker。
- **DoD**: controlled seller/facilitator に対し自律決済が通り、settle 後にのみ配信、retry で二重払いしない、`settlement_tx_signature` で on-chain 突合でき、terminal 成功のみ `audit_log` に確定計上され投影に反映（事前 reservation なし）。

### Phase 4 — 利回り（[06](06-defi-yield.md)）— **M2**
- **成果物**: Kamino deposit/withdraw/swap、spendable_yield（raw 会計）、流動性ゲート、`yield_realize→pay` 2段（非アトミック中間障害処理）、position sync、principal_basis 保護。
- **DoD**: 利回り余力内の決済が principal を割らない（不変条件）、即時 redeem 不能は `budget_illiquid` で払わない、中間障害で資金喪失しない。

### Phase 5 — 監査 / コンプラ（[07](07-audit-compliance.md)）— **M3 一部**
- **成果物**: hash-chain 監査ログの検証/運用 UI、CSV/API export、税/会計 export（JPY 換算）、規制姿勢ペーパー（弁護士確定）。
- **DoD**: 監査ログの改ざん検知が検証可能、on-chain 突合が取れる、規制姿勢ペーパーが商談提示可能。

### Phase 6 — エンプラ統制（[08](08-enterprise-controls.md)）— **M3**
- **成果物**: SSO/SAML/OIDC 本実装（Okta/Entra/Google・JIT・グループ→ロール）、RBAC、IP allowlist、緊急停止（agent/org・伝播追跡）、agent registry、active-agent 課金、セキュリティモード（standard）。
- **DoD**: SSO ログイン→RBAC が効く、緊急停止が backend 即時＋vault 伝播で効く（SLA を明示）、active 数が監査と突合可能。

### Phase 7 — 仕上げ（[10](10-api.md)）— **GA**
- **成果物**: SDK `subly.fetch` ヘルパ、Webhook（署名/再送）、対応 facilitator 拡大、customer-managed key モード（需要次第）、レート制限/ハードニング。
- **DoD**: 開発者が 1 関数で自律決済でき、Webhook が冪等受信でき、外部監査に耐えるセキュリティ。

## 11.7 後続（MVP 外・需要で着手）

[01](01-product-overview.md)/[03](03-wallet-and-signing.md)/[08](08-enterprise-controls.md) の後続項目。MVP では作らない。

- **customer KMS-HSM signer**（[03 §3.6.2](03-wallet-and-signing.md)）・**private deployment**（[08 §8.9](08-enterprise-controls.md)）。
- **メール作成 embedded wallet**（Privy/Turnkey、海外鍵基盤の所在論点、[07 §7.8](07-audit-compliance.md)）。
- **Squads on-chain guard / multisig**（[03 §3.10](03-wallet-and-signing.md)）— 最強の即時停止・オンチェーン上限が要る顧客向け。
- **決済ターゲット拡大**: ①settlement tx を観測できる Solana x402 売り手対応の堅牢化 → ②**Pay.sh エコシステム**（x402 経路に内包・カタログ統合、[05 §5.10.1](05-payments-x402-mpp.md)）→ ③**Stripe MPP アダプタ**（[05 §5.10.2](05-payments-x402-mpp.md)、Pay.sh の後）→ ④**premium subly-yield-exact facilitator path**（[05 §5.1](05-payments-x402-mpp.md)）。

## 11.8 リスクレジスタ（→ 対応）

| リスク | 影響 | 対応 |
|-------|------|------|
| カストディ該当と判断される（[07 §7.5](07-audit-compliance.md)） | 事業停止級 | 法務トラック Day 1・ローカル signer の「鍵を持たない」を主軸・規制姿勢ペーパー |
| OWS Layer A / Solana decoder が弱い（S1） | ポリシー強制が backend 依存に | mainnet 自律署名を延期。decoder を完成させるか、Layer B 寄せ＋極小上限＋将来 Squads を法務整理に反映 |
| 緊急停止の伝播遅延（S2/[08 §8.6](08-enterprise-controls.md)） | 暴走時の損害 | 伝播 SLA 明示・保守的 per-tx 上限・将来 on-chain guard |
| JPYC が Solana 未発行（[README](README.md)） | エンプラ要件と不一致 | **USDC-on-Solana 建てで確定**（顧客も JPYC 必須でない）。JPYC 必須要望が出たら再検討（監視のみ・格下げ） |
| Kamino 流動性不足（S3/[06 §6.15](06-defi-yield.md)） | 利回り払い不成立 | 即時 redeem 可能 vault に限定・流動性ゲート |
| facilitator 未配信（[05 §5.14 #1](05-payments-x402-mpp.md)） | 支払ったのに未配信 | 低信頼 seller に allowlist/上限・on-chain 突合・契約担保 |
| settlement tx を観測できない | 会計確定できない | M1 は `settlement_tx_signature` を返す seller/facilitator のみに限定。未観測は `settlement_unconfirmed` で消費確定しない |
| pre-revenue の runway（[README](README.md)） | 資金切れ | M1 を最短化しアクセラ商談を前倒し |

## 11.9 未解決事項

ここは実装運用の詰め。M1 着手前の必須 gate は [README](README.md) の「M1 実装ゲート」と Phase 0 DoD に集約する。

1. **チーム規模と並列度**: 上記フェーズ/トラックを何人で何並列に回せるか（Phase 0 の spike は順序律速になり得る）。
2. **gate 期間の上限**: S1/S2/S4 にどれだけ時間を割き、いつ「M1 を延期/代替に倒す」判断をするか（設計差し戻しの締切）。
3. **M1 の最小 seller**: デモは `settlement_tx_signature` を確実に取得できる経路を選ぶ。**第一候補は x402 本番導入済みの実在 Solana 売り手（例: Nansen＝USDC on Solana・無料 settlement 枠でテスト可）**。**目標は settlement tx を観測できる Solana x402 売り手で順次対応を広げること**で、Pay.sh 前段の x402 サービスを次の検証対象にする。
4. **法務確定の所要**: 規制姿勢ペーパー確定までのリードタイムと、それが GTM のどこをゲートするか。
5. **vault 運用主体**: 対象 Kamino vault を Subly が curator として用意するか（[06 §6.15 #1](06-defi-yield.md)）。
