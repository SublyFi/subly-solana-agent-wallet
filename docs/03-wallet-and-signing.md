# 03. Wallet and Signing

最終更新: 2026-06-28 JST

本書は鍵管理と署名の設計を定める。基本方針は [README](README.md) 決定#2/#3、[01 §1.2](01-product-overview.md)、[02 §2.4](02-architecture.md) に従う。

## 3.1 原則

1. **Subly は秘密鍵を一切保有しない（Kova 型・非カストディ第一）。** 鍵はユーザー/顧客の環境に置く。
2. **署名は鍵のある場所で行う。** Subly は canonical transaction を組み立て、署名要求を出すだけ。送信は操作によって担い手が異なる（x402 payment は seller 側 facilitator が submit、Kamino 操作は Subly が submit。[3.7](#37-署名フローpayment-例)）。
3. **署名前に structured intent を検証する。** 署名器は「組み立てられた tx の中身が、意図した操作と一致するか」を decode して照合してから署名する（盲目署名の禁止）。
4. **自律署名はユーザーの事前委譲の範囲に限る。** 上限・allowlist・命令種別で制約し、ユーザーはいつでも撤回できる。
5. **鍵基盤は差し替え可能（`AgentWalletSigner` 抽象）。** ローカル signer を第一実装とし、顧客 KMS-HSM、（後続オプションとして）メール作成 embedded wallet を同じ契約の裏に置く。

## 3.2 Solana 固有の前提（重要）

Solana のベースアカウントは「**keypair を持つ者が全権**」であり、EVM の account abstraction のような**オンチェーンの per-tx 上限・allowlist はネイティブに存在しない**。したがって：

- **ポリシー（上限・allowlist・命令種別）はオフチェーンの署名境界で enforce する。** 署名器がポリシー違反の tx の署名を**拒否**することで効かせる（Turnkey / Coinbase CDP のポリシーエンジンと同方式）。
- **「委譲の撤回」**は、自己保有鍵モデルでは「ユーザーがエージェントの署名アクセスを無効化する／鍵をローテーションする」ことを意味する。オンチェーンに委譲レコードがあるわけではない。
- SPL Token の `delegate` だけでは yield budget・allowlist・Kamino 操作・命令単位の制御を表現できない（参考 `docs/subly/technical-design.md`）。MVP は full keypair signer ＋ オフチェーンポリシーを前提にする。
- **将来オプション**: Squads 等のスマートコントラクトウォレットを使えば、自律署名を保ったまま**オンチェーンで上限・allowlist を enforce**できる（署名器が侵害されても上限を超えられない）。別途、人手承認が許される操作では multisig 共署名も選べる。詳細と使い分けは [3.10](#310-将来オプション-スマートコントラクトウォレット)。MVP 外。

> この帰結: 自己保有鍵＋オフチェーンポリシーでは、**ポリシーの強制力は「署名器が正しく拒否すること」に依存する**。署名器の実装健全性（intent 検証）が安全性の要。

## 3.3 `AgentWalletSigner` 抽象

すべての鍵基盤はこの契約を実装する。Subly backend は具体実装を知らずに署名を依頼する。

```ts
interface AgentWalletSigner {
  // 公開鍵（Solana address）を返す。秘密鍵は決して返さない。
  getPublicKey(): Promise<Ed25519PublicKey>;

  // 全操作（payment / deposit / withdraw / swap / yield_realize）共通の署名口。
  // 操作種別は intent.action で判別する。実装は
  // (1) message を decode し (2) SublyPolicyContext sidecar と intent に一致するか検証し
  // (3) ポリシー（上限・allowlist・命令種別・expiry）を満たすか確認し
  // (4) 満たす場合のみ ed25519 署名を返す。違反は SignerRejection を投げる。
  signIntent(
    intent: SignedActionIntent,
    policyContext: SublyPolicyContext,
    canonicalMessage: Uint8Array, // serialize 済み Solana message
  ): Promise<Ed25519Signature>;

  // 委譲の有効性（このエージェント署名が許可されているか・撤回されていないか）。
  getDelegationStatus(): Promise<DelegationStatus>;
}
```

契約上の不変条件:

- **秘密鍵は実装境界の外に出ない。** `getPublicKey` はあっても `getPrivateKey` は存在しない。
- **盲目署名の禁止。** `canonicalMessage` のハッシュだけを承認材料にしてはならない。message を decode し、`SublyPolicyContext` sidecar と intent の両方に突き合わせる。
- **ポリシー違反は署名前に拒否。** Subly backend を信用して署名するのではなく、署名器側でも独立に検証する（多層防御）。
- **撤回の即時反映。** `getDelegationStatus` が `revoked` を返す状態では署名しない。

## 3.4 SignedActionIntent（署名前に検証する構造化意図）

署名器は canonical message を decode し、以下の intent と完全一致することを確認する。旧 `docs/subly/technical-design.md` からは「盲目署名禁止・命令突合・raw integer」の安全要件だけを継承し、M1 は買い手側標準 x402 構成として定義する。MPP は後続 adapter だが、同じ検証原則を継承する。

共通フィールド:

```text
intentId            Subly が採番する一意キー（idempotency）
action              "payment" | "deposit" | "withdraw" | "swap" | "yield_realize"
wallet              署名するエージェント wallet の公開鍵
network             solana mainnet の cluster id
feePayer            この tx の fee payer。payment(x402)では seller 側 facilitator
                    （402 要件 extra.feePayer）。Subly が submit する Kamino 操作
                    （deposit/withdraw/swap/yield_realize）では Subly sponsor。
                    いずれも token authority にはならない
computeBudget       compute unit limit / price 上限
expiresAt           失効時刻
recentBlockhash     / lastValidBlockHeight
preparedMessageHash 組み立て済み message のハッシュ（一致確認用）
policyContextHash   Layer A custom executable に渡す SublyPolicyContext sidecar の
                    canonical hash（一致確認用）
```

payment（M1: 標準 x402）固有:

```text
sellerRequestId        seller 側の請求一意キー
httpMethod, canonicalResourceUrl, requestBodyHash
requestBindingHash     上記＋amount/asset/payTo を束ねたハッシュ（リプレイ防止）
asset                  USDC mint
amountRawUsdc          支払額（raw integer）
payTo                  seller のウォレット
sellerUsdcAta          payTo に対応する USDC ATA
sourceUsdcAta          支払い元 = エージェント自身の USDC ATA
```

yield_realize（利回り払いの前段。[01 §1.4](01-product-overview.md) の2段の①）固有:

```text
vault                  Kamino vault
shareMint
maxSharesToRedeem      上限（redeem しすぎない）
destinationUsdcAta     必ず「エージェント自身の ATA」。Subly のアカウント禁止
requiredWithdrawRawUsdc
```

deposit / withdraw / swap の固有フィールド（Kamino/Jupiter 操作）は [06-defi-yield.md](06-defi-yield.md) で定義する。いずれも本書の共通フィールドと検証原則（盲目署名禁止・intent 一致・ポリシー充足）に従う。

署名器は次の不一致を必ず拒否する: wallet / network / asset(USDC mint) / amount / payTo / sellerUsdcAta / sourceUsdcAta / requestBindingHash / computeBudget 上限超過 / expiry 超過 / preparedMessageHash 不一致 / policyContextHash 不一致 / 想定外の writable account や追加 token 移動。**feePayer は想定値（payment では 402 要件が指定する facilitator、Subly 操作では Subly sponsor）と一致し、かつ token authority/source/destination を兼ねないこと**を確認する。yield_realize では `destinationUsdcAta == エージェント自身の ATA`、`vault/shareMint` 一致、`maxSharesToRedeem` 超過なしを確認。

> payment(x402) では、エージェント wallet は支払い元 authority として **部分署名**するだけ（tx の提出と fee 負担は seller 側 facilitator）。Subly が submit するのは Kamino 操作系の tx に限る。詳細は [3.7](#37-署名フローpayment-例) と [05](05-payments-x402-mpp.md)。

## 3.5 自律署名と委譲モデル

エージェントは人手の都度承認なしに支払う。これを非カストディと両立させる構造:

1. **事前委譲（Delegation Grant）**: ユーザーが「このエージェントに、これらのポリシー範囲で、対話なし署名を許可する」を明示的に作成する。Grant には署名ポリシー（[04](04-policy-engine.md)）が紐づく。**Grant の作成・変更・撤回は SSO/OIDC 認証済みの管理者操作としてゲートする**（人間の認証→エージェントへの委譲、の線。[02 §2.2 認証の2レイヤー](02-architecture.md)）。将来オプションとして、エージェント(ワークロード)側を OIDC ワークロード ID で認可し、どの実行体がこの Grant を使えるかを縛れる。
2. **ポリシー境界での enforce**: 署名器は各署名前に Grant とポリシーを評価し、範囲内のみ署名する。
3. **撤回（Revocation）**: ユーザーはいつでも Grant を無効化できる。自己保有鍵モデルでは、撤回 = エージェント実行プロセスの署名アクセス停止＋必要なら鍵ローテーション（[3.8](#38-鍵ライフサイクル)）。
4. **監査**: すべての署名は監査ログに記録（[07](07-audit-compliance.md)）。

> 規制上の核心（[01 §1.2](01-product-overview.md) と整合）: 「対話なし移転」自体は鍵の所在と無関係に資金決済法のカストディ論点に触れ得る。本設計は (a) Subly が鍵を持たない、(b) ユーザーが事前委譲し上限内、(c) いつでも撤回可、(d) 上限超は構造的に署名拒否、の4点で非該当性を支える。最終判断は法的意見（[07](07-audit-compliance.md)）。

## 3.6 署名器の実装

### 3.6.1 ローカル signer（第一実装・Kova 型・OWS ベース／最初に作るのはこれだけ）

CLI/SDK がユーザー/エージェントの環境内で鍵を生成・保管・署名する。**最初のフェーズで実装するのはこのローカル signer のみ**。顧客 KMS-HSM（[3.6.2](#362-顧客-kms-hsm-signerエンプラ国内保管後続フェーズ)）と embedded（[3.6.3](#363-メール作成-embedded-walletprivy--turnkey後続オプション)）は後続フェーズ。

- **基盤は OWS（Open Wallet Standard）を採用**（[3.9](#39-移植性と-ows-採用)）。OWS は「ローカルでポリシーゲート署名・全チェーン対応（Solana 含む）」を定義する MoonPay 由来のオープン標準で、Subly の自己保有鍵モデルと一致する。鍵フォーマット・暗号化・key isolation・署名・ポリシーのサブスペックを再利用し、独自実装を最小化する（integration-first）。
- **生成**: ed25519 keypair をユーザー環境で生成。Subly に秘密鍵を送らない。
- **保管（at rest）**: AES-256-GCM で暗号化（OWS storage/key-isolation サブスペック準拠）。署名時のみ復号し、protected memory で扱い使用後に消去。
- **署名器の実行場所（重要・カストディ整理の核心）**: **ローカル signer はユーザー/エージェントの環境で動かす**。Subly は intent と canonical message を渡すだけで、**鍵の保持も署名の実行も Subly 側で行わない**。これにより Subly は「単独で取引を実行できない」＝ Kova と同じ非カストディ整理になる（[3.12 #1](#312-未解決事項要調査要法的意見)）。
- **自律署名のための復号鍵の所在**: サーバ常駐エージェントの場合、署名プロセスが実行時に復号鍵へアクセスできる必要がある。**ここが自己保有鍵＋自律＋サーバ運用の核心的トレードオフ**: 鍵（または復号材料）はエージェントのランタイムに存在するため、**そのランタイムの保護がセキュリティ境界**になる。Kova はこれをユーザーのマシンに置くことで解決している。
- **署名**: `signIntent` で message を decode・検証し、ローカル鍵で ed25519 署名。
- **適合**: CLI/SDK 中心の開発者・本気ビルダー。Subly の第一ターゲット wedge。

#### ローカル signer の標準デプロイプロファイル（M1 必須）

M1 では「ローカル signer」と言っても、実行場所を曖昧にしない。以下を標準プロファイルとして実装・ドキュメント化する。

| プロファイル | 使い所 | 復号材料 | M1 での扱い |
|---|---|---|---|
| interactive CLI | 開発者の手元デモ・オンボーディング | 人間が passphrase 入力。OS keychain への保存は任意 | サポート |
| agent runtime | 無人で有料 API を呼ぶ agent | Subly Data Plane token（backend 認証）＋ OWS local agent token（ローカル vault 署名）。passphrase/owner mode は agent に渡さない | **M1 の標準** |
| customer-managed runtime | 顧客環境の KMS/HSM/専用 gateway | 顧客管理 | 後続 |

M1 の `agent runtime` では次を必須にする。

- owner passphrase / owner token を agent process に渡さない。agent は Subly Data Plane token と OWS local agent token のみを使う。Subly backend は OWS local agent token の平文を受け取らない。
- Layer A policy は署名ごとにローカル vault 側で評価し、backend の allow 判定だけでは署名しない。
- policy version と grant version を intent に載せ、vault 側 version と不一致なら fail-closed。
- emergency revoke は backend 側で新規 prepare を即時停止し、オンライン agent には `ows key revoke` command / policy 再登録 command を配送する。オフライン・分断・memory 抽出済み agent は完全停止できないため、per-tx/rolling cap と短い expiry で損害上限を持つ。
- 標準の tx expiry / grant refresh TTL を短くし、長寿命の署名済み payment payload を作らない。

### 3.6.2 顧客 KMS-HSM signer（エンプラ・国内保管／後続フェーズ）

> **これは Enterprise-Secure 向けの「独自 Wallet」相当で、最初のフェーズでは作らない。** まずローカル signer（[3.6.1](#361-ローカル-signer第一実装kova-型ows-ベース最初に作るのはこれだけ)）で出し、顧客が自社 KMS-HSM に鍵を置きたいというエンプラ需要が固まってから実装する。`AgentWalletSigner` 抽象により後から差し込める。

鍵を顧客自身の KMS/HSM に置き、Subly は署名 API を呼ぶだけ（remote signing）。

- **鍵**: 顧客の AWS KMS（key spec `ECC_NIST_EDWARDS25519`＝ed25519。AWS KMS は 2025-11 に EdDSA 対応。Solana tx 署名は署名アルゴリズム `ED25519_SHA_512` + MessageType:RAW を使う＝標準 Ed25519。東京リージョンで国内保管）、AWS CloudHSM（PKCS#11 / EdDSA）、または顧客オンプレ HSM。秘密鍵は KMS/HSM 外に出ない。
- **アクセス**: 顧客が鍵ポリシー＋IAM で Subly のロールに `kms:Sign`（または HSM の署名権限）を**範囲限定で付与**。顧客はいつでも**撤回**でき、CloudTrail 等で監査可能。
- **検証の所在（重要）**: KMS の `Sign` は与えられたバイト列に署名するだけで、**メッセージ内容のポリシー（上限・allowlist・intent 一致）を KMS 自体は enforce できない**。よって intent 検証は署名サービス層で行う必要がある。ここで注意: もし **Subly が intent 検証と `kms:Sign` 権限の両方を握る**と、Subly が侵害された場合に検証を飛ばして KMS 署名を呼べてしまい、§3.11 の多層防御がこのティアで崩れる。Enterprise-Secure の堅牢版は、**顧客側が運用する検証ゲートウェイ（または顧客の co-sign / 上限 enforce）を署名経路に挟み**、ポリシー強制が Subly 単独に依存しないようにする。最低限、KMS grant/IAM を最小権限にし、CloudTrail で全署名を顧客が監査できるようにする。
- **非カストディ性**: 鍵は顧客のもの、顧客が撤回可能、Subly は鍵を持たない＝最も強い非カストディ＋国内保管。顧客は自社資金を自己管理し、Subly はツール。
- **適合**: 情シス/セキュリティが鍵を自社保持したいエンプラ。Enterprise-Secure ティア。

### 3.6.3 メール作成 embedded wallet（Privy / Turnkey）＝後続オプション

利便性が高い（メールだけで Solana wallet 作成、シードフレーズ不要）が、**優先度を下げる**。

- **モデル**: Privy/Turnkey の TEE/MPC（AWS Nitro Enclave + Shamir/MPC）。秘密鍵は enclave 内、プロバイダにも露出しない設計。server-side / session signer で自律署名。
- **位置づけ**: 鍵基盤が鍵を預かる構成に近づき、対話型でない自律署名では非カストディの主張が（ローカル/顧客鍵より）弱い。よって**最初は採用せず、利便性重視ユーザー向けの後続オプション**として `AgentWalletSigner` 裏に追加する。
- **非カストディ整理**: プロバイダは「ユーザー認証が必須なら非カストディ」だが、Subly が server-side signer を運用して対話なし署名する場合、実質支配の論点が残る（[01 §1.2](01-product-overview.md)）。採用時は法的整理を併せて行う。

## 3.7 署名フロー（payment 例）

```text
1. エージェントが有料 API を呼ぶ → seller が 402（M1 は x402）
2. Subly client が 402 を parse、POST /payments/prepare
3. Subly backend:
   - ポリシー/budget/liquidity 検証（[04][06]）
   - canonical Solana message を組み立て（USDC transfer。利回り払いなら前段に yield_realize）
   - SignedActionIntent と preparedMessageHash を保存
4. AgentWalletSigner.signIntent(intent, policyContext, message):
   - message を decode → policyContext / intent と一致確認 → ポリシー確認
   - 満たせば ed25519 署名（支払い元 authority としての**部分署名**）、違反なら SignerRejection
5. Subly client が部分署名済み payment を x402 v2 の `PAYMENT-SIGNATURE`（legacy seller は `X-PAYMENT` adapter）に載せ seller へ retry
6. seller（その facilitator）が verify・settle:
   - **facilitator が fee payer として tx を submit・確認**し、成功後に seller が API レスポンスを返す
```

重要（買い手側 x402 の帰結）:

- **標準 x402 では settle/submit と fee 負担は seller 側 facilitator が行う。** Subly（買い手）は payment tx を組み立ててエージェント鍵で部分署名するだけで、自ら settle しない。fee payer も facilitator（402 要件の `feePayer`）。
- **Subly が自ら submit するのは Kamino 操作系（deposit / withdraw / swap / yield_realize）の tx のみ**で、そこでは Subly sponsor が fee payer としてのみ共署名し得る。Subly sponsor は token authority / source / destination にはならない。
- 利回り払い時は手順3の前に `yield_realize`（Kamino withdraw → **エージェント自身の USDC ATA**）を Subly が submit して現金化し、その USDC で上記 x402 支払いを行う。Subly 側に USDC をプールしない（[01 §1.4](01-product-overview.md)）。
- 上記の facilitator / feePayer / 部分署名モデルは **x402 SVM exact 固有**。MPP（Stripe Machine Payments Protocol）は credential・network・settlement rail が x402 と同一でないため、署名・提出・fee 負担の担い手が異なり得る。MPP の差分は [05-payments-x402-mpp.md](05-payments-x402-mpp.md) で定義し、本書の共通検証原則（盲目署名禁止・intent 一致・ポリシー充足・feePayer 想定値一致）は維持する。

## 3.8 鍵ライフサイクル

| 局面 | ローカル signer | 顧客 KMS-HSM |
|------|----------------|--------------|
| 生成 | ユーザー環境で ed25519 生成 | 顧客 KMS/HSM 内で生成 |
| 保管 | AES-256-GCM 暗号化 + シークレットストア | KMS/HSM 内（外に出ない） |
| バックアップ/復旧 | ユーザー責任。OWS 互換 export で移植（[3.9](#39-移植性と-ows-採用)） | KMS/HSM のバックアップ機構 |
| ローテーション | 新 keypair 生成 → 資金/position 移行 → 旧鍵失効 | KMS key rotation または新鍵移行 |
| 撤回 | 署名アクセス停止 + 必要に応じローテーション | IAM/鍵ポリシーで Subly の署名権限を剥奪 |
| 紛失 | ユーザーが復号材料を失えば資金喪失（非カストディの本質的リスク） | 顧客の KMS 運用に従う |

非カストディの代償として「鍵を失えば Subly は助けられない」。これは正直に UX とドキュメントで伝える（過大な復旧約束をしない）。

## 3.9 移植性と OWS 採用

**方針: OWS（Open Wallet Standard）を採用する。** OWS は MoonPay が 2026-03-23 にオープンソース化した、AI エージェント向けの鍵管理・署名のオープン標準（GitHub `open-wallet-standard/core`、npm/PyPI 配布）。

採用理由:

- **設計が一致**: OWS のリポジトリ定義は「**Local, policy-gated signing and wallet management for every chain**」＝ Subly の自己保有鍵・ポリシーゲート署名モデルそのもの。
- **Solana 対応**: EVM/**Solana**/Bitcoin/Cosmos/Tron/TON ほか複数チェーンを公式サポート。Solana Foundation も支持。ed25519 を含む。
- **実装の節約（integration-first）**: storage / signing / policies / agent access / key isolation / lifecycle / chains の7サブスペックと参照実装が揃う。独自に AES-256-GCM 保管や key isolation を作り込まず再利用できる。
- **ロックインしない/相互運用**: OWS 互換ツールへ鍵を export/import 可能（Kova と同じ訴求）。Subly は鍵フォーマットで囲い込まず、ポリシー/yield/コンプラ/UX で差別化する。
- **エコシステム**: Circle・PayPal・Solana/Ethereum Foundation 等 15+ 組織が参画。競合 Kova も採用済みで、業界標準化の流れに乗れる。

留意:

- OWS は新しい標準（2026-03 リリース）で仕様が進化中。バージョン追従と、Subly の `AgentWalletSigner` 抽象を OWS signing サブスペックにマッピングする設計を [3.12](#312-未解決事項要調査要法的意見) で詰める。
- OWS はあくまで鍵・署名・キーレベルのポリシー層。Subly のサーバ側ポリシー/budget/監査/x402 payer は OWS の上に Subly が作る。

## 3.10 将来オプション: スマートコントラクトウォレット

Squads 等の Solana スマートウォレットは**2つの異なる強化**を与える。混同しないこと。

- **(a) オンチェーンのポリシー enforce（自律署名と両立する）**: Squads の Spending Limits のような仕組みで、エージェント鍵による自律署名を**オンチェーンで上限・allowlist 内に制約**できる。オフチェーン署名境界に依存せず、署名器が侵害されても上限を超えられない。自律署名を保ったまま統制を強化できる。
- **(b) multisig 共署名（自律署名とは両立しない）**: 2-of-N でユーザー鍵を必須参加者にすると「Subly 単独で動かせない」をオンチェーンで証明できるが、**毎 tx にユーザー共署名が必要なため自律署名は成立しない**。高額決済や設定変更など人手承認が許される操作にのみ向く。
- 代償（共通）: 実装/監査コスト、tx サイズ・compute、UX 複雑性。

MVP 外。(a)＝「自律＋オンチェーン統制」、(b)＝「重要操作の人手ゲート」として、需要が固まれば使い分ける。

## 3.11 セキュリティ考慮（署名境界）

- **intent 検証が最重要防御線**（[3.3](#33-agentwalletsigner-抽象)）。Subly backend が侵害されても、署名器が intent/ポリシー違反を拒否すれば被害を限定できる。
- **多層防御**: backend 側でもポリシー検証し、署名器側でも独立に検証する（片方の侵害で破られない）。ただし顧客 KMS ティアで検証層と `kms:Sign` 権限を Subly が兼ねると独立性が崩れるため、堅牢版は顧客側検証ゲートウェイを挟む（[3.6.2](#362-顧客-kms-hsm-signerエンプラ国内保管)）。
- **fee payer の権限分離**: fee payer は token authority/source/destination・share authority を兼ねてはならない。payment(x402) では fee payer = seller 側 facilitator（402 要件指定）、Subly 操作(deposit/withdraw/swap/yield_realize) では fee payer = Subly sponsor。署名器は feePayer が想定値と一致し authority を兼ねないことを検証する（[02 §2.3](02-architecture.md)）。
- **ローカル signer のランタイム保護**: 復号材料が置かれる環境の最小権限・分離・監視。
- **撤回の即時性**: revoked 状態の署名を確実に止める。

### 3.11.1 Solana intent decoder（M1 mainnet gate）

OWS custom executable で Solana tx が `raw_hex` として渡る場合、Subly は `subly-solana-intent-decoder` を独立モジュールとして実装する。これは単なる spike ではなく、M1 の mainnet 自律署名ゲートである。

最小検証対象:

- message header / account keys / address lookup table 解決後の writable/signature set。
- `feePayer` が intent の expected fee payer と一致し、token authority/source/destination を兼ねないこと。
- `recentBlockhash` / `lastValidBlockHeight` / `expiresAt` が intent と一致し、期限切れでないこと。
- ComputeBudget instruction が許可値以下で、未知の compute/prioritization 命令が無いこと。
- payment では USDC mint、source ATA、seller ATA、seller `payTo`、amount、program id、`TransferChecked` instruction が intent と一致すること。
- yield_realize/deposit/withdraw/swap では vault/share mint/source/destination/minAmountOut/maxShares など action 固有フィールドが一致すること。
- 想定外の token transfer、approve/delegate、close account、system transfer、CPI 起点 instruction、未知 program id、追加 writable account を拒否すること。
- `preparedMessageHash` が backend 保存値と一致すること。

テスト要件:

- golden tx は x402 direct payment / yield_realize / deposit / withdraw / swap を最低 1 本ずつ。
- 改ざん tx は amount、seller ATA、fee payer、mint、compute budget、additional transfer、ALT 差し替え、expired blockhash、unknown instruction をそれぞれ独立に用意し、すべて fail-closed。
- decoder の依存 Solana SDK version と SPL Token instruction parser version を lockfile とセキュリティレビュー対象にする。

### 3.11.2 decoder / program レジストリ（capability 拡張の要）

この Wallet の対応 DeFi/操作を増やすたび、decoder は「対応 program が増える」。これを**プログラム・レジストリ**として構造化し、機能追加を executable の書き直しではなく**モジュール登録**にする（[02 §2.8](02-architecture.md) の中核）。

- **形**: `{ program_id → { decoder, constraint_schema } }` の登録表。`subly-solana-intent-decoder` はこの表を引いて各 program の instruction を解釈し、`policy_config` の制約と突合する。
- **default-deny を絶対に緩めない**: レジストリに**登録された program_id・instruction のみ**通す。未登録 program、未知 instruction、追加 writable account、想定外の CPI 起点は**拒否**（[3.11.1](#3111-solana-intent-decoderm1-mainnet-gate) の拒否対象を維持）。機能追加は「許可リストへの opt-in 追加」であって、デフォルト緩和ではない。
- **版管理と同期**: decoder/レジストリの拡張ごとに policy version を切り、`ows policy create` で各エージェントのローカル vault に再登録（version 不一致は fail-closed、[04 §4.8](04-policy-engine.md)）。
- **OWS を fork しない**: レジストリと decoder は OWS の **custom executable（escape hatch）の中**に置く。OWS の signing/policy core は変更しない。新チェーンを足す場合は OWS の Supported Chains 作法（CAIP-2、[3.9](#39-移植性と-ows-採用)）に従い、チェーンごとに decoder 系統を分ける。
- **追加手順（program 1つ＝将来例: Jupiter。実装予定ではなく手本）**: (1) program_id と instruction レイアウトを登録、(2) decoder module 実装（金額・mint・min_out・経由 account 抽出）、(3) constraint_schema（許可プログラム・slippage 上限等）を定義、(4) golden/mutation テスト、(5) 版を切って vault 同期。adapter 側（tx 組み立て）は [06 §6.17](06-defi-yield.md)。

## 3.12 未解決事項

ここは「実装を止める未定義」ではなく、M1 gate と後続オプションの分類である。M1 で必須なのは #2/#3 の実機検証、#1 の規制姿勢ペーパー化。

1. **自律署名の非カストディ整理（Kova 先行例で前進）**: Kova は鍵をユーザーのマシンにローカル保持し「プラットフォームは単独で取引を実行できない」構成で、FSA の carve-out（事業者が秘密鍵を保有しない）に該当し非カストディとして**登録不要の公算**。Subly のローカル signer（[3.6.1](#361-ローカル-signer第一実装kova-型ows-ベース最初に作るのはこれだけ)）も Subly が鍵も署名も持たない同型なので、同じ整理を採れる。**「Kova がこの構成で国内運用（TDSE と PoC 等）している」ことを実務上の先行例として扱う**。ただし Kova の整理も行政判断が確定したものではないため、最終確認は弁護士（[07](07-audit-compliance.md)）。残る論点は「対話なし自律署名（利用者の関与なし移転）」の評価で、事前委譲＋上限＋撤回＋構造的拒否で支える。
2. **サーバ運用エージェントの復号材料の所在（M1 gate）**: 論点は [3.6.1](#361-ローカル-signer第一実装kova-型ows-ベース最初に作るのはこれだけ) の標準デプロイプロファイルに落とした。残作業は OWS 実装で agent runtime に owner passphrase を渡さないこと、Subly Data Plane token＋OWS local agent token だけで自律署名できること、revoke command 伝播後に復号不能になることを実機確認する。
3. **OWS の `AgentWalletSigner` マッピング設計**: OWS 採用は決定（[3.9](#39-移植性と-ows-採用)）。マッピングは [3.13](#313-ows--agentwalletsigner-マッピング軽量調査) に整理。S1（Layer A 表現力＝custom executable で可・Solana は raw_hex を自前デコードし `SublyPolicyContext` sidecar と突合）/S2（失効・ポリシー更新は OWS 内即時・遅延は伝播経路のみ）は [3.13 実機調査の確定事項](#313-ows--agentwalletsigner-マッピング軽量調査) で確定。残りは **M1 gate** として、Solana decoder＋sidecar 入力契約の実装（[3.11.1](#3111-solana-intent-decoderm1-mainnet-gate)）・revoke 伝播・バージョン追従を実機検証する。
4. **顧客 KMS-HSM ティアは後続フェーズ**: 最初は作らない（[3.6.2](#362-顧客-kms-hsm-signerエンプラ国内保管後続フェーズ)）。エンプラ需要が固まってから実装。AWS KMS の ed25519 対応は確認済（2025-11、`ECC_NIST_EDWARDS25519` + `ED25519_SHA_512`/RAW）なので、実装時に Solana tx 組み込み・レイテンシ・東京リージョン・RAW サイズ上限を実機検証。
5. **Squads 等スマートウォレットは最初は不要**: MVP 外（[3.10](#310-将来オプション-スマートコントラクトウォレット)）。オンチェーン上限 enforce や人手ゲートが必要になってから検討。

## 3.13 OWS → `AgentWalletSigner` マッピング（軽量調査）

リポジトリ（`open-wallet-standard/core`）・Docs（docs.openwallet.sh）・SDK 仕様を読んだ範囲の整理（実際に動かす PoC は [3.12 #3](#312-未解決事項) で別途）。

### OWS の構成（実体）

- **9 仕様 / 7 サブスペック**: Specification・Storage Format・**Signing Interface**・**Policy Engine**・**Agent Access Layer**・Key Isolation・Wallet Lifecycle・Supported Chains・Conformance/Security。MIT ライセンス。
- **署名 API**: `sign`（生 tx）・`signAndSend`・`signMessage`。エージェントは MCP の `ows_sign`（chainId ＋ transaction object）/ REST / SDK から呼ぶ。Node SDK `@open-wallet-standard/core`（`createWallet` / `signMessage` / CLI）、`@open-wallet-standard/adapters`（viem / **Solana** / WDK）。
- **ポリシーは復号の前に評価**: 「pre-signing policy engine gates agent ops **before decryption**」。標準ポリシーは chain allowlist・expiry・**custom executables**。`ows policy create`（JSON）で vault に登録。
- **Agent Access**: エージェントは**平文鍵を見ない**。scoped API token で認証し、`ows key create / list / revoke`。
- **トークン境界**: OWS の scoped API token はローカル vault を開けて署名するための**ローカル資格情報**であり、Subly backend の Data Plane 認証 token とは別物。Subly は OWS local agent token の平文を受け取らない。
- **保管**: `~/.ows/wallets/` に暗号化 at rest、署名パス内でのみ復号、in-process memory を hardened＋使用後 wipe。
- **Solana**: Ed25519、derivation `m/44'/501'/0'/0'`。

### マッピング表

| Subly（03） | OWS | 備考 |
|---|---|---|
| `getPublicKey` | `createWallet` / vault の公開鍵 | |
| `signIntent`（部分署名） | Signing Interface `sign` / `ows_sign`（chainId+tx） | x402 は部分署名で OK |
| 盲目署名禁止＝**structured intent 一致検証** | **Policy Engine の custom executable**（復号前に走る・fail-closed） | OWS 宣言的ルールは `allowed_chains`/`expires_at` の2つのみ。intent 一致は custom executable で実装するが、OWS が標準で渡す Solana tx は `raw_hex` のみ（EVM のみパース）なので、Subly は (a) Solana デコード、(b) requestBindingHash 等を含む `SublyPolicyContext` sidecar の入力契約、の両方を実装する（後述 S1） |
| 上限・seller allowlist・yield-budget 条件（[04](04-policy-engine.md)） | custom executable ＋ Subly backend Policy Engine | per-tx 上限・命令 allowlist・feePayer 検証は custom executable で表現可能。状態系（ローリング上限・利回り）は backend。多層で持つ |
| Delegation Grant / `getDelegationStatus` / 撤回 | **Subly Grant + OWS Agent Access Layer** | Grant は Subly backend では `subly_data_plane_token`＋policy 参照、ローカル vault では OWS local agent token＋policy に分かれる。撤回＝backend grant 無効化（新規 prepare 即拒否）＋オンライン SDK/agent への `ows key revoke` command 配送（API キーファイル削除→その token で復号不能、後述 S2）。**ポリシーが効くのは agent モード(API token)のみ。owner モード(passphrase)は迂回するため自律エージェントには passphrase を使わせない** |
| at-rest 暗号化 / 復号材料の所在（[3.12 #2](#312-未解決事項)） | **Storage Format ＋ Key Isolation** | 自前で作らず OWS の key isolation 指針に従う |
| 鍵ライフサイクル（[3.8](#38-鍵ライフサイクル)） | **Wallet Lifecycle**（creation/recovery/rotation/deletion） | |
| エージェント連携（SDK/MCP wedge） | OWS の **MCP server** / SDK / REST | 開発者 wedge にそのまま使える |

### 設計上の含意（重要）

1. **intent 検証は OWS の「復号前 custom executable policy」として実装するのが筋。** OWS は「鍵を触る前にポリシー評価」を仕様化しているので、Subly の盲目署名禁止・intent 一致をここに載せると、§3.3 の「署名前検証」が vault レベルで強制される（backend 任せより堅い）。ただし OWS 標準の Solana 入力は raw tx だけなので、Subly が `SublyPolicyContext` sidecar を custom executable に渡す入力契約を実装できることが S1 の一部になる。
2. **金融ポリシー（USDC 上限・seller allowlist・yield-budget・requestBindingHash）は OWS 内蔵では不足。** Subly の Policy Engine（[04](04-policy-engine.md)）が本体で、それを (a) OWS custom executable として vault 側でも、(b) Subly backend でも評価する多層防御にする。
3. **Grant/撤回は Subly backend と OWS local vault の2層でマッピングする。** SSO で認証した管理者が Subly Grant を作り、backend は `subly_data_plane_token` を発行する。SDK/CLI は対応する OWS local agent token＋policy をローカル vault に登録する。Subly は OWS local token の平文を保持しない（[3.5](#35-自律署名と委譲モデル) / [02 §2.2](02-architecture.md)）。
4. **復号材料の所在（[3.12 #2](#312-未解決事項)）は OWS Key Isolation に委ねる**。Subly はデプロイ指針として OWS の key isolation を採用し、独自設計を最小化。
5. **限界**: OWS は鍵・署名・キーレベルのポリシー層まで。x402 payer・後続 MPP adapter・budget 会計・監査・税・国内コンプラは OWS の外で Subly が作る（[01](01-product-overview.md) の「作る/作らない」線引きと一致）。

### Layer A に渡す `SublyPolicyContext` sidecar（S1 必須）

OWS custom executable が Solana tx の `raw_hex` だけを受け取る場合、tx から復元できない支払い文脈（`sellerRequestId`、HTTP request binding、policy/grant version 等）を検証できない。よって Subly SDK は署名時に次の sidecar を canonical JSON として custom executable へ渡す。

```text
SublyPolicyContext:
  intent_id, action_type, wallet, network
  policy_id, policy_version, grant_id, grant_version
  prepared_message_hash, policy_context_hash
  request_binding_hash
  expected_asset_mint, expected_amount_raw_usdc
  expected_source_ata, expected_destination_ata, expected_pay_to
  expected_fee_payer, compute_budget_limits
  expires_at, recent_blockhash, last_valid_block_height
```

入力契約:

- `policy_context_hash = hash(canonical(SublyPolicyContext without policy_context_hash))` を `SignedActionIntent` と `action_intents` に保存する。
- SDK は `canonical_message` と `SublyPolicyContext` を同時にローカル signer に渡す。custom executable は raw tx decode 結果と sidecar を照合し、不一致なら fail-closed。
- sidecar は署名対象の説明であり秘密ではないが、改ざんされると危険なので canonical hash と policy/grant version で固定する。
- OWS 実装で sidecar を復号前 custom executable に渡せない場合、S1 は失敗扱いとし、mainnet 自律署名へ進まない。

### 実機調査の確定事項（S1 / S2、2026-06-28 OWS 仕様調査）

[11 §11.3](11-implementation-plan.md) の S1（Layer A 表現力）/S2（失効・同期の即時性）を OWS 仕様で調査した結果:

- **S1 = ✅ 方向性は表現可能 / 実装 gate は残る**: OWS Policy Engine は宣言的ルール（`allowed_chains`/`expires_at` の2つのみ）＋ **custom executable**（外部プログラム・`PolicyContext` JSON を stdin 受領・`{allow,reason}` 返却・**復号前に実行**・fail-closed）。per-tx 上限・命令種別 allowlist・宛先 allowlist・feePayer 検証は custom executable で表現可能（`policy_config` に上限値/allowlist を渡せる）。**ただし Solana の tx は `PolicyContext.transaction` に `raw_hex`（生バイト）のみ**で渡る（OWS のパースは EVM 限定）ため、requestBindingHash 等を含む intent 一致には上記 `SublyPolicyContext` sidecar が必須。→ **Subly は custom executable 内に Solana tx デシリアライズ＋SPL transfer 金額/命令種別/feePayer 抽出＋sidecar 照合を自前実装する**。sidecar を復号前に渡せない場合は S1 失敗で mainnet 自律署名を延期する。
- **S2 = ✅ OWS 内は即時、遅延は Subly の伝播経路のみ**: ポリシーは毎署名時に `~/.ows/policies/` からローカル評価＝**更新即時反映**。`ows key revoke`（SDK `revokeApiKey`）は API キーファイル（鍵を token で再暗号化したコピー）を削除＝**その token で復号不能＝即時無効**。Subly はこのローカルトークンを保持しないため、緊急停止は (a) backend grant 無効化で新規 prepare を即時停止、(b) オンライン SDK/agent への revoke command 配送で OWS 側へ反映、の2段になる。遅延の正体は **backend→エージェント環境のローカル vault への伝播経路**であり OWS 内部ではない。エージェントがオンラインなら即時、残る穴は (1) オフライン/分断、(2) 鍵を memory 抽出済みの悪意エージェント（自己保有鍵共通の限界・Subly は元々鍵を持たない）。最強の即時停止が要る顧客は Squads on-chain guard（[3.10](#310-将来オプション-スマートコントラクトウォレット)）。

### 次アクション（実装 PoC）

確定事項を踏まえ、`@open-wallet-standard/core` を Solana devnet で動かし、(1) wallet 作成→ed25519 署名、(2) **Solana raw_hex をデコードして `SublyPolicyContext` sidecar と突合し、per-tx 上限＋命令 allowlist＋feePayer を強制する custom executable** を登録し復号前に拒否できるか、(3) OWS local agent token の scoped 発行と revoke command 伝播、(4) MCP `ows_sign` 経由の自律署名、を実装検証する。
