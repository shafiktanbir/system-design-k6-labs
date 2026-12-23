-- ============================================================================
-- Real PostgreSQL 16 Schema for All 7 Famous System Design Labs (3-Stage Ladder)
-- ============================================================================

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lab_app') THEN
    CREATE ROLE lab_app LOGIN PASSWORD 'lab_app_pass' NOBYPASSRLS;
  ELSE
    ALTER ROLE lab_app WITH LOGIN PASSWORD 'lab_app_pass' NOBYPASSRLS;
  END IF;
END
$$;

GRANT CONNECT ON DATABASE sd_labs TO lab_app;
GRANT USAGE ON SCHEMA public TO lab_app;

-- ----------------------------------------------------------------------------
-- LAB 01: Payment Wallet & AI-Agent x402 Credit Ledger (RLS + Idempotency + Audit)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS wallets (
  tenant_id TEXT NOT NULL,
  borrower_id TEXT NOT NULL,
  balance_cents BIGINT NOT NULL,
  credit_limit_cents BIGINT NOT NULL,
  max_per_tx_cents BIGINT NOT NULL DEFAULT 5000,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, borrower_id)
);

ALTER TABLE wallets ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallets FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS wallets_tenant_rls ON wallets;
CREATE POLICY wallets_tenant_rls ON wallets
  USING (
    current_setting('app.rls_bypass_stage1', true) = 'on'
    OR tenant_id = current_setting('app.current_tenant', true)
  )
  WITH CHECK (
    current_setting('app.rls_bypass_stage1', true) = 'on'
    OR tenant_id = current_setting('app.current_tenant', true)
  );

CREATE TABLE IF NOT EXISTS payment_idempotency_keys (
  tenant_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  http_status INT NOT NULL,
  response_body JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS audit_ledger (
  seq BIGSERIAL PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  borrower_id TEXT NOT NULL,
  idempotency_key TEXT,
  decision TEXT NOT NULL,
  amount_cents BIGINT NOT NULL,
  prev_hash TEXT NOT NULL,
  entry_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audit_ledger_tenant_seq ON audit_ledger (tenant_id, seq DESC);

-- Per-tenant head lock table so concurrent borrowers in the same tenant serialize SHA-256 chain appends cleanly
CREATE TABLE IF NOT EXISTS tenant_audit_heads (
  tenant_id TEXT PRIMARY KEY,
  head_hash TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settlement_outbox (
  id BIGSERIAL PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  borrower_id TEXT NOT NULL,
  voucher_id TEXT NOT NULL UNIQUE,
  merchant TEXT NOT NULL,
  amount_cents BIGINT NOT NULL,
  voucher_json JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  settled_tx_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- LAB 02: High-Read URL Shortener & Cache Stampede
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS short_urls (
  code TEXT PRIMARY KEY,
  long_url TEXT NOT NULL,
  clicks BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS url_click_events (
  id BIGSERIAL PRIMARY KEY,
  code TEXT NOT NULL,
  stage TEXT NOT NULL,
  clicked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_url_clicks_code ON url_click_events (code);

-- ----------------------------------------------------------------------------
-- LAB 03: Multi-Channel Notification & Webhook Engine (SKIP LOCKED + DLQ)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS notifications (
  id BIGSERIAL PRIMARY KEY,
  idempotency_key TEXT UNIQUE,
  channel TEXT NOT NULL DEFAULT 'webhook',
  priority INT NOT NULL DEFAULT 0, -- 10 = high (2FA OTP), 0 = normal/marketing
  recipient TEXT NOT NULL,
  template TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING', -- PENDING | DELIVERED | FAILED_LOST | DLQ
  attempts INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 3,
  simulate_transient_fail BOOLEAN NOT NULL DEFAULT false,
  simulate_malformed_poison BOOLEAN NOT NULL DEFAULT false,
  last_error TEXT,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  delivered_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_notifications_pending_prio
  ON notifications (priority DESC, id ASC)
  WHERE status = 'PENDING';

-- ----------------------------------------------------------------------------
-- LAB 04: Ticketmaster High-Concurrency Seat Booking & Deadlock Elimination
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS seats (
  seat_id TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'AVAILABLE', -- AVAILABLE | HELD | BOOKED
  held_by TEXT,
  hold_token TEXT,
  held_until TIMESTAMPTZ,
  booked_by TEXT
);

CREATE TABLE IF NOT EXISTS seat_bookings (
  id BIGSERIAL PRIMARY KEY,
  seat_id TEXT NOT NULL,
  buyer_id TEXT NOT NULL,
  stage TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_seat_bookings_stage_seat ON seat_bookings (stage, seat_id);

-- ----------------------------------------------------------------------------
-- LAB 05: Amazon E-Commerce Flash-Sale Checkout, Compensating Saga & Outbox
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS products_inventory (
  sku TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  price_cents INT NOT NULL,
  available_qty INT NOT NULL,
  reserved_qty INT NOT NULL DEFAULT 0,
  sold_qty INT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS inventory_reservations (
  idempotency_key TEXT PRIMARY KEY,
  sku TEXT NOT NULL,
  user_id TEXT NOT NULL,
  qty INT NOT NULL,
  status TEXT NOT NULL DEFAULT 'RESERVED', -- RESERVED | CONFIRMED | COMPENSATED | EXPIRED_SWEPT
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ecommerce_orders (
  order_id TEXT PRIMARY KEY,
  idempotency_key TEXT UNIQUE,
  user_id TEXT NOT NULL,
  sku TEXT NOT NULL,
  qty INT NOT NULL,
  stage TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ecommerce_outbox (
  id BIGSERIAL PRIMARY KEY,
  order_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL,
  published BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- LAB 06: WhatsApp / Uber Multi-Pod Real-Time Chat & Monotonic Cursor
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS chat_messages (
  seq BIGSERIAL PRIMARY KEY,
  room_id TEXT NOT NULL,
  idempotency_key TEXT UNIQUE,
  sender_id TEXT NOT NULL,
  sender_pod TEXT NOT NULL,
  stage TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_chat_room_seq ON chat_messages (room_id, seq ASC);

-- ----------------------------------------------------------------------------
-- LAB 07: Distributed API Gateway Rate Limiter (SQL vs Redis Lua)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS gateway_fixed_buckets (
  tenant_id TEXT NOT NULL,
  bucket_id BIGINT NOT NULL,
  req_count INT NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, bucket_id)
);

CREATE TABLE IF NOT EXISTS gateway_sliding_logs (
  id BIGSERIAL PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  req_ms BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gateway_sliding_tenant_ms ON gateway_sliding_logs (tenant_id, req_ms DESC);

-- Permissions: lab_app can read/write application tables, and ONLY INSERT+SELECT on immutable audit_ledger!
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO lab_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO lab_app;
REVOKE UPDATE, DELETE ON audit_ledger FROM lab_app;
