-- Subly initial schema — canonical per docs/09-data-model.md
-- Conventions:
--   * raw integer money/share/rate stored as NUMERIC(.,0) (exact, no float, SQL-aggregatable)
--   * every directly-queried business table carries org_id (tenant isolation, 9.1 #1)
--   * audit_log is the ONLY authoritative store; everything else is working-state or
--     a rebuildable projection (9.1).

-- ------------------------------------------------------------------ identity / keys (9.3)

CREATE TABLE orgs (
  org_id                 TEXT PRIMARY KEY,
  name                   TEXT NOT NULL,
  sso_config_json        JSONB,
  ip_allowlist_cidr      TEXT[] NOT NULL DEFAULT '{}',
  default_security_mode  TEXT NOT NULL DEFAULT 'standard'
                           CHECK (default_security_mode IN ('standard','customer_managed_key','private_deployment')),
  plan                   TEXT NOT NULL DEFAULT 'standard',
  status                 TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE org_users (
  org_id     TEXT NOT NULL REFERENCES orgs(org_id),
  user_sub   TEXT NOT NULL,
  email      TEXT NOT NULL,
  roles      TEXT[] NOT NULL DEFAULT '{}',
  status     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_sub)
);

-- wallets holds the 1:1 authority (wallets.agent_id UNIQUE). No private key material.
CREATE TABLE wallets (
  wallet_pubkey TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL REFERENCES orgs(org_id),
  agent_id      TEXT NOT NULL,
  signer_kind   TEXT NOT NULL CHECK (signer_kind IN ('local_ows','customer_kms','embedded')),
  ows_key_ref   TEXT,
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','revoked','rotating')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (agent_id)
);

CREATE TABLE agents (
  agent_id      TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL REFERENCES orgs(org_id),
  display_name  TEXT NOT NULL,
  wallet_pubkey TEXT NOT NULL,
  active_grant_id TEXT,
  security_mode TEXT NOT NULL DEFAULT 'standard'
                  CHECK (security_mode IN ('standard','customer_managed_key')),
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','revoked')),
  created_by    TEXT,
  last_signed_at TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_id, wallet_pubkey)
);

-- circular references resolved via deferrable FKs (insert both rows in one tx)
ALTER TABLE wallets
  ADD CONSTRAINT wallets_agent_fk FOREIGN KEY (agent_id) REFERENCES agents(agent_id)
  DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE agents
  ADD CONSTRAINT agents_wallet_fk FOREIGN KEY (wallet_pubkey) REFERENCES wallets(wallet_pubkey)
  DEFERRABLE INITIALLY DEFERRED;

-- ------------------------------------------------------------------ delegation / policy (9.4)

CREATE TABLE signing_policies (
  policy_id               TEXT NOT NULL,
  version                 INTEGER NOT NULL,
  org_id                  TEXT NOT NULL REFERENCES orgs(org_id),
  -- Layer A per-tx cap is MANDATORY: no unlimited grant can exist (04 §4.4).
  per_tx_cap_raw_usdc     NUMERIC(39,0) NOT NULL CHECK (per_tx_cap_raw_usdc > 0),
  asset_allowlist         TEXT[] NOT NULL DEFAULT '{}',
  instruction_allowlist   TEXT[] NOT NULL DEFAULT '{}',
  seller_allowlist_static TEXT[] NOT NULL DEFAULT '{}',
  rolling_caps_json       JSONB,
  conditional_yield_json  JSONB,
  velocity_json           JSONB,
  allowed_actions         TEXT[] NOT NULL DEFAULT '{}',
  fee_payer_expected_rule JSONB,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (policy_id, version)
);

CREATE TABLE delegation_grants (
  grant_id          TEXT PRIMARY KEY,
  org_id            TEXT NOT NULL REFERENCES orgs(org_id),
  wallet_pubkey     TEXT NOT NULL REFERENCES wallets(wallet_pubkey),
  agent_id          TEXT NOT NULL REFERENCES agents(agent_id),
  status            TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked','expired')),
  subly_data_plane_token_ref TEXT,
  ows_local_key_ref TEXT,
  policy_id         TEXT NOT NULL,
  policy_version    INTEGER NOT NULL,
  created_by        TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at        TIMESTAMPTZ,
  version           INTEGER NOT NULL DEFAULT 1,
  FOREIGN KEY (policy_id, policy_version) REFERENCES signing_policies(policy_id, version)
);
-- at most one active grant per agent (04 §4.4)
CREATE UNIQUE INDEX delegation_grants_one_active
  ON delegation_grants (agent_id) WHERE status = 'active';

CREATE TABLE seller_lists (
  list_id       TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL REFERENCES orgs(org_id),
  kind          TEXT NOT NULL CHECK (kind IN ('allow','deny')),
  pay_to        TEXT NOT NULL,
  source        TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','external_feed')),
  screening_ref TEXT,
  updated_by    TEXT,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX seller_lists_org_pay ON seller_lists (org_id, pay_to);

-- ------------------------------------------------------------------ intent spine + details (9.5)

CREATE TABLE action_intents (
  intent_id              TEXT PRIMARY KEY,
  org_id                 TEXT NOT NULL REFERENCES orgs(org_id),
  wallet_pubkey          TEXT NOT NULL REFERENCES wallets(wallet_pubkey),
  agent_id               TEXT NOT NULL REFERENCES agents(agent_id),
  grant_id               TEXT NOT NULL REFERENCES delegation_grants(grant_id),
  policy_id              TEXT NOT NULL,
  policy_version         INTEGER NOT NULL,
  action_type            TEXT NOT NULL
                           CHECK (action_type IN ('payment','yield_realize','deposit','withdraw','swap')),
  submitter              TEXT CHECK (submitter IN ('facilitator','subly_sponsor')),
  fee_payer_expected     TEXT,
  network                TEXT NOT NULL DEFAULT 'solana-mainnet',
  compute_budget_json    JSONB,
  prepared_message_hash  TEXT,
  policy_context_hash    TEXT,
  signed_payload_encrypted BYTEA,
  signed_payload_expires_at TIMESTAMPTZ,
  recent_blockhash       TEXT,
  last_valid_block_height BIGINT,
  status                 TEXT NOT NULL DEFAULT 'prepared'
                           CHECK (status IN ('prepared','approval_required','signed','sent','settled','failed','expired')),
  tx_signature           TEXT,
  terminal_at            TIMESTAMPTZ,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at             TIMESTAMPTZ,
  version                INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX action_intents_org_status ON action_intents (org_id, status);
CREATE INDEX action_intents_wallet ON action_intents (org_id, wallet_pubkey);

CREATE TABLE payment_details (
  intent_id             TEXT PRIMARY KEY REFERENCES action_intents(intent_id),
  org_id                TEXT NOT NULL REFERENCES orgs(org_id),
  rail                  TEXT NOT NULL CHECK (rail IN ('x402','mpp')),
  seller_request_id     TEXT NOT NULL,
  http_method           TEXT,
  canonical_resource_url TEXT,
  request_body_hash     TEXT,
  request_binding_hash  TEXT NOT NULL,
  asset_mint            TEXT NOT NULL,
  amount_raw_usdc       NUMERIC(39,0) NOT NULL CHECK (amount_raw_usdc >= 0),
  pay_to                TEXT NOT NULL,
  seller_usdc_ata       TEXT,
  source_usdc_ata       TEXT,
  route                 TEXT NOT NULL DEFAULT 'direct' CHECK (route IN ('direct','yield_realize_then_pay')),
  yield_realize_intent_id TEXT,
  UNIQUE (org_id, rail, seller_request_id, request_binding_hash)
);

CREATE TABLE yield_realize_details (
  intent_id                    TEXT PRIMARY KEY REFERENCES action_intents(intent_id),
  org_id                       TEXT NOT NULL REFERENCES orgs(org_id),
  vault                        TEXT NOT NULL,
  share_mint                   TEXT,
  payment_intent_id            TEXT,
  required_withdraw_raw_usdc   NUMERIC(39,0) NOT NULL CHECK (required_withdraw_raw_usdc >= 0),
  shares_to_redeem_raw         NUMERIC(39,0),
  max_shares_to_redeem_raw     NUMERIC(39,0),
  destination_usdc_ata         TEXT NOT NULL,
  estimated_fee_debt_raw_usdc  NUMERIC(39,0),
  principal_basis_before_raw_usdc NUMERIC(39,0),
  post_position_value_raw_usdc NUMERIC(39,0)
);

CREATE TABLE deposit_details (
  intent_id                       TEXT PRIMARY KEY REFERENCES action_intents(intent_id),
  org_id                          TEXT NOT NULL REFERENCES orgs(org_id),
  vault                           TEXT NOT NULL,
  share_mint                      TEXT,
  source_usdc_ata                 TEXT,
  amount_raw_usdc                 NUMERIC(39,0) NOT NULL CHECK (amount_raw_usdc >= 0),
  actual_delta_usdc_raw           NUMERIC(39,0),
  actual_delta_shares_raw         NUMERIC(39,0),
  principal_basis_before_raw_usdc NUMERIC(39,0),
  principal_basis_after_raw_usdc  NUMERIC(39,0)
);

CREATE TABLE withdraw_details (
  intent_id                       TEXT PRIMARY KEY REFERENCES action_intents(intent_id),
  org_id                          TEXT NOT NULL REFERENCES orgs(org_id),
  vault                           TEXT NOT NULL,
  share_mint                      TEXT,
  destination_usdc_ata            TEXT,
  requested_shares_raw            NUMERIC(39,0),
  max_shares_raw                  NUMERIC(39,0),
  instant_only                    BOOLEAN NOT NULL DEFAULT true,
  actual_delta_usdc_raw           NUMERIC(39,0),
  principal_basis_before_raw_usdc NUMERIC(39,0),
  principal_basis_after_raw_usdc  NUMERIC(39,0)
);

CREATE TABLE swap_details (
  intent_id            TEXT PRIMARY KEY REFERENCES action_intents(intent_id),
  org_id               TEXT NOT NULL REFERENCES orgs(org_id),
  input_mint           TEXT NOT NULL,
  output_mint          TEXT NOT NULL,
  amount_in_raw        NUMERIC(39,0) NOT NULL CHECK (amount_in_raw >= 0),
  min_amount_out_raw   NUMERIC(39,0) NOT NULL CHECK (min_amount_out_raw >= 0),
  owner_ata            TEXT,
  actual_amount_out_raw NUMERIC(39,0)
);

-- ------------------------------------------------------------------ positions / projections (9.6, 9.7)

CREATE TABLE wallet_positions (
  org_id                  TEXT NOT NULL REFERENCES orgs(org_id),
  wallet_pubkey           TEXT NOT NULL REFERENCES wallets(wallet_pubkey),
  vault                   TEXT NOT NULL,
  staked_shares_raw       NUMERIC(39,0) NOT NULL DEFAULT 0,
  unstaked_shares_raw     NUMERIC(39,0) NOT NULL DEFAULT 0,
  total_shares_raw        NUMERIC(39,0) NOT NULL DEFAULT 0,
  exchange_rate_scaled    NUMERIC(39,0),
  rate_scale              NUMERIC(39,0),
  principal_basis_raw_usdc NUMERIC(39,0) NOT NULL DEFAULT 0,
  principal_basis_source  TEXT,
  fee_debt_raw_usdc       NUMERIC(39,0) NOT NULL DEFAULT 0,
  safety_buffer_raw_usdc  NUMERIC(39,0) NOT NULL DEFAULT 0,
  kamino_position_snapshot_json JSONB,
  kamino_pnl_snapshot_json JSONB,
  last_synced_slot        BIGINT,
  rebuilt_from_seq        BIGINT,
  version                 INTEGER NOT NULL DEFAULT 1,
  status                  TEXT NOT NULL DEFAULT 'active'
                            CHECK (status IN ('active','needs_baseline_reset','observed_only')),
  PRIMARY KEY (wallet_pubkey, vault)
);

CREATE TABLE sync_events (
  sync_id                 TEXT PRIMARY KEY,
  org_id                  TEXT NOT NULL REFERENCES orgs(org_id),
  wallet_pubkey           TEXT NOT NULL,
  vault                   TEXT NOT NULL,
  event_type              TEXT NOT NULL
                            CHECK (event_type IN ('subly_deposit','kamino_ui_deposit','kamino_ui_withdraw','external_share_move')),
  tx_signature            TEXT,
  delta_shares_raw        NUMERIC(39,0),
  delta_principal_raw_usdc NUMERIC(39,0),
  classification          TEXT NOT NULL DEFAULT 'classified'
                            CHECK (classification IN ('classified','needs_baseline_reset','observed_only')),
  source_endpoint         TEXT,
  field_path              TEXT,
  raw_snapshot_json       JSONB,
  observed_slot           BIGINT,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE spend_counters (
  org_id          TEXT NOT NULL REFERENCES orgs(org_id),
  wallet_pubkey   TEXT NOT NULL,
  window_kind     TEXT NOT NULL CHECK (window_kind IN ('day','week','month')),
  window_start    DATE NOT NULL,
  spent_raw_usdc  NUMERIC(39,0) NOT NULL DEFAULT 0,
  rebuilt_from_seq BIGINT,
  version         INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (wallet_pubkey, window_kind, window_start)
);

-- ------------------------------------------------------------------ approvals (9.8)

CREATE TABLE approval_requests (
  approval_id      TEXT PRIMARY KEY,
  org_id           TEXT NOT NULL REFERENCES orgs(org_id),
  intent_id        TEXT NOT NULL REFERENCES action_intents(intent_id),
  wallet_pubkey    TEXT NOT NULL,
  agent_id         TEXT NOT NULL,
  requested_by     TEXT,
  requested_action TEXT NOT NULL
                     CHECK (requested_action IN ('payment','yield_realize','deposit','withdraw','swap')),
  request_summary_json JSONB,
  reason_code      TEXT,
  status           TEXT NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending','approved','rejected','expired','cancelled')),
  approver_sub     TEXT,
  decision_reason  TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at       TIMESTAMPTZ,
  decided_at       TIMESTAMPTZ,
  version          INTEGER NOT NULL DEFAULT 1,
  UNIQUE (intent_id)
);
CREATE INDEX approval_requests_pending ON approval_requests (org_id, agent_id, created_at)
  WHERE status = 'pending';

-- ------------------------------------------------------------------ audit / billing / controls (9.9)

CREATE TABLE audit_sequences (
  org_id    TEXT PRIMARY KEY REFERENCES orgs(org_id),
  last_seq  BIGINT NOT NULL DEFAULT 0,
  last_hash TEXT NOT NULL DEFAULT '',
  version   INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE audit_log (
  audit_id        TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES orgs(org_id),
  seq             BIGINT NOT NULL,
  prev_hash       TEXT NOT NULL,
  record_hash     TEXT NOT NULL,
  event_type      TEXT NOT NULL
                    CHECK (event_type IN ('payment','yield_realize','deposit','withdraw','swap',
                                          'policy_decision','signing','grant_change','sync','admin_action')),
  ref_id          TEXT,
  payload_json    JSONB NOT NULL,
  on_chain_tx     TEXT,
  occurred_at_utc TIMESTAMPTZ NOT NULL,
  occurred_at_jst TEXT NOT NULL,
  UNIQUE (org_id, seq)
);

-- Append-only enforcement: reject UPDATE and DELETE at the DB layer (9.9).
CREATE OR REPLACE FUNCTION audit_log_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only: % is forbidden', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_log_no_update
  BEFORE UPDATE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_append_only();
CREATE TRIGGER audit_log_no_delete
  BEFORE DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_append_only();

CREATE TABLE policy_decisions (
  decision_id        TEXT PRIMARY KEY,
  org_id             TEXT NOT NULL REFERENCES orgs(org_id),
  wallet_pubkey      TEXT,
  agent_id           TEXT,
  grant_id           TEXT,
  intent_id          TEXT,
  layer              TEXT NOT NULL CHECK (layer IN ('A','B')),
  result             TEXT NOT NULL CHECK (result IN ('allow','deny')),
  reason_code        TEXT,
  evaluated_caps_json JSONB,
  observed_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX policy_decisions_org_intent ON policy_decisions (org_id, intent_id);

CREATE TABLE agent_activity (
  org_id         TEXT NOT NULL REFERENCES orgs(org_id),
  agent_id       TEXT NOT NULL,
  billing_period TEXT NOT NULL,
  first_active_at TIMESTAMPTZ,
  signed_count   BIGINT NOT NULL DEFAULT 0,
  billable       BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (org_id, agent_id, billing_period)
);

CREATE TABLE emergency_actions (
  action_id     TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL REFERENCES orgs(org_id),
  scope         TEXT NOT NULL CHECK (scope IN ('agent','org')),
  target        TEXT,
  action        TEXT NOT NULL CHECK (action IN ('pause','resume')),
  actor_sub     TEXT,
  reason        TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  propagated_at TIMESTAMPTZ
);

CREATE TABLE admin_audit (
  audit_ref   TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL REFERENCES orgs(org_id),
  actor_sub   TEXT,
  action      TEXT NOT NULL
                CHECK (action IN ('role_change','grant_create','grant_revoke','emergency_pause',
                                  'ip_allowlist_change','sso_config_change','export')),
  target      TEXT,
  before_json JSONB,
  after_json  JSONB,
  ip          TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ------------------------------------------------------------------ shared master (9.11)

CREATE TABLE seller_screening (
  pay_to           TEXT PRIMARY KEY,
  screening_status TEXT NOT NULL CHECK (screening_status IN ('clear','flagged','blocked')),
  source           TEXT,
  screened_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
