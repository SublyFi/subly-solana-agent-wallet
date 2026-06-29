# Claude / エージェントから使う（MCP 接続）

Subly はエージェント側に同居する **stdio MCP サーバー**として動く（鍵はローカル、署名もローカル＝非カストディ）。Claude Desktop / Claude Code / Cline / Codex など MCP 対応クライアントから `subly_fetch` ツールが見える。

## 1. 準備

```bash
pnpm install && pnpm build
solana-keygen new -o ~/.subly/agent.json     # エージェントの鍵（このファイルだけが秘密鍵の置き場）
# 本番決済するなら: この公開鍵に USDC を入れる（fee は facilitator 負担で SOL 不要）
```

## 2. 起動確認

```bash
SUBLY_AGENT_KEYPAIR_PATH=~/.subly/agent.json \
SOLANA_RPC_URL=https://your-rpc \
SUBLY_PER_TX_CAP_USDC=0.5 SUBLY_DAILY_CAP_USDC=5 \
node dist/bin/mcp-server.js     # stderr に "subly mcp ready: wallet=..." が出れば OK
```

環境変数: `SUBLY_AGENT_KEYPAIR_PATH`(必須) / `SOLANA_RPC_URL` / `SUBLY_USDC_MINT` / `SUBLY_NETWORK` / `SUBLY_PER_TX_CAP_USDC` / `SUBLY_DAILY_CAP_USDC` / `SUBLY_DATA_DIR`。

## 3. Claude Desktop に登録

`claude_desktop_config.json` の `mcpServers` に:

```json
{
  "mcpServers": {
    "subly": {
      "command": "node",
      "args": ["/absolute/path/subly-wallet/dist/bin/mcp-server.js"],
      "env": {
        "SUBLY_AGENT_KEYPAIR_PATH": "/Users/you/.subly/agent.json",
        "SOLANA_RPC_URL": "https://your-rpc",
        "SUBLY_PER_TX_CAP_USDC": "0.5",
        "SUBLY_DAILY_CAP_USDC": "5"
      }
    }
  }
}
```

Claude Code なら: `claude mcp add subly -- node /absolute/path/.../dist/bin/mcp-server.js`（env は `-e KEY=VAL` で付与）。

## 4. 使い方

LLM に「この有料 API を取得して」と頼むと `subly_fetch(url)` が呼ばれ、402 が来たらポリシー範囲内で自律決済して本文を返す。上限超過などは throw せず構造化結果（`denied` 等）で返るのでループ暴走しない。`subly_wallet_info` でウォレット住所と上限を確認できる。

## 注意（実機ゲート）

`subly_fetch` の決済が実際にオンチェーンで成立するには (1) ウォレットに USDC、(2) 有効な RPC、(3) settlement tx を観測できる実在 Solana x402 売り手、が必要（`docs/gates/phase0-gates.md` の S4）。それまでは安全に 402 を解釈し、決済不能なら構造化エラーを返す。
