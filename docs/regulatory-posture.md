# Subly 規制姿勢ペーパー（ドラフト / 商談提示用 1 枚）

最終更新: 2026-06-29 ／ 実装トラッキング用ドラフト。**法的助言ではない。** 最終確定は弁護士（[docs/07 §7.11](07-audit-compliance.md)）。

## 主張（一行）

**Subly は秘密鍵を保有せず、単独で利用者の暗号資産を移転できない非カストディ・ソフトウェアである。** 利用者が自己保有鍵（OWS ローカル signer）で、事前委譲したポリシー範囲内の取引を自ら署名する。Subly は tx の組み立てと（Kamino 操作の）submit を補助するのみ。

## 設計が支える論拠（実装で検証済み）

| 規制論点 | 設計上の担保 | コードでの裏付け |
|---|---|---|
| カストディ非該当（資金決済法 2条7項4号） | Subly は秘密鍵を持たない。`wallets` に秘密鍵列なし、signer に `getPrivateKey` 経路なし | `src/signer/local-ows.ts`（鍵は closure・非公開）、`src/db/migrations/0001_init.sql`（公開鍵と `ows_key_ref` のみ）、`auth/tokens` 不変条件テスト |
| 単独移転不能 | 送金の authority は常に自己保有鍵の署名。fee sponsor は fee payer / close 先のみ | decoder `fee_payer_holds_authority` 拒否、yield_realize は destination=自分の ATA 強制 |
| 盲目署名の禁止 | 署名前に tx を decode し structured intent と突合、不一致は fail-closed | `src/decoder/`（golden + 改ざん 20+ ケース）、`src/signer/local-ows.ts` |
| 自律署名＝利用者の関与 | 事前委譲（Grant）＋per-tx 上限必須＋ローリング上限＋撤回即時＋構造的署名拒否 | `src/policy/`（per-tx 上限なし Grant 不能、Layer B、revoke）、Layer A decoder |
| 監査・改ざん検知（証跡信頼性） | append-only hash-chain 監査ログ（DB の唯一の正本）。改ざん・削除を検知 | `src/audit/`（append-only DB トリガ、`verifyAuditChain` の改ざん検知テスト） |
| 国内データ保管 | DB（実質 audit_log）・PII を国内リージョンに。鍵も資金も Subly DB に無い | `02 §2.6` / Phase 0 インフラトラック |
| 税/会計の説明可能性 | 課税イベント候補を JPY 換算付きで export（raw integer 正本＋表示換算） | `src/audit/export.ts` / `src/audit/tax.ts` |

## 残る論点（弁護士確認事項・事業ゲート）

1. **自律署名が「利用者の関与」として十分か**（事前委譲＋上限＋撤回で支える）。
2. **新設仲介業（媒介のみ）該当性** — Subly は資金を保有・媒介せずソフトウェア提供、という整理。
3. **電子決済手段等取引業** — USDC を預からず移転支援する構成。
4. **税** — 課税イベント確定・所得区分・JPY 評価方法・原価法。
5. **2027 見込みの金商法移管後**の枠組みでの再評価。

> 先行例: Kova 型（鍵ローカル・プラットフォーム単独取引不能）の国内運用を実務上の参照とする（行政の確定判断ではない）。

## 改ざん検知の検証方法（監査人向け）

`verifyAuditChain(org)` が seq 連番・prev_hash 連鎖・record_hash 再計算を検証し、改ざん／削除を `brokenAtSeq` で特定する。資金移動イベントは `on_chain_tx`（settlement tx）にリンクし、オンチェーン事実と突合できる（`src/payments/reconcile.ts`）。
