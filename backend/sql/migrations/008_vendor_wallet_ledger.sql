DROP TABLE IF EXISTS wallet_funding_attempts CASCADE;
DROP TABLE IF EXISTS wallet_transactions CASCADE;
DROP TABLE IF EXISTS wallet_accounts CASCADE;

CREATE TABLE IF NOT EXISTS vendor_wallet_accounts (
  vendor_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  available_ngn NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (available_ngn >= 0),
  pending_ngn NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (pending_ngn >= 0),
  withdrawn_ngn NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (withdrawn_ngn >= 0),
  total_earned_ngn NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (total_earned_ngn >= 0),
  currency CHAR(3) NOT NULL DEFAULT 'NGN',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS vendor_bank_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  bank_name TEXT NOT NULL,
  bank_code TEXT NOT NULL,
  account_name TEXT NOT NULL,
  account_number_encrypted TEXT NOT NULL,
  account_number_last4 CHAR(4) NOT NULL,
  paystack_recipient_code TEXT,
  verified BOOLEAN NOT NULL DEFAULT FALSE,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  verified_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS vendor_bank_accounts_default_idx
  ON vendor_bank_accounts (vendor_id) WHERE is_default;
CREATE INDEX IF NOT EXISTS vendor_bank_accounts_vendor_idx
  ON vendor_bank_accounts (vendor_id, created_at DESC);

CREATE TABLE IF NOT EXISTS vendor_wallet_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN (
    'sale_pending', 'sale_settlement', 'sale_refund',
    'campaign_funding', 'campaign_refund', 'withdrawal',
    'withdrawal_failed', 'dispute_hold', 'dispute_release',
    'platform_fee', 'adjustment'
  )),
  direction TEXT NOT NULL CHECK (direction IN ('credit', 'debit')),
  status TEXT NOT NULL CHECK (status IN (
    'pending', 'completed', 'failed', 'reversed', 'disputed', 'cancelled'
  )),
  amount_ngn NUMERIC(14, 2) NOT NULL CHECK (amount_ngn > 0),
  order_id UUID REFERENCES orders(id) ON DELETE SET NULL,
  campaign_id UUID REFERENCES advertising_campaigns(id) ON DELETE SET NULL,
  withdrawal_id UUID,
  reference TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS vendor_wallet_transactions_reference_idx
  ON vendor_wallet_transactions (reference);
CREATE INDEX IF NOT EXISTS vendor_wallet_transactions_vendor_created_idx
  ON vendor_wallet_transactions (vendor_id, created_at DESC);

CREATE TABLE IF NOT EXISTS vendor_ledger_entries (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  vendor_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_code TEXT NOT NULL,
  debit_ngn NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (debit_ngn >= 0),
  credit_ngn NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (credit_ngn >= 0),
  reference TEXT NOT NULL,
  transaction_id UUID REFERENCES vendor_wallet_transactions(id) ON DELETE SET NULL,
  order_id UUID REFERENCES orders(id) ON DELETE SET NULL,
  campaign_id UUID REFERENCES advertising_campaigns(id) ON DELETE SET NULL,
  description TEXT NOT NULL DEFAULT '',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT vendor_ledger_entry_balanced
    CHECK ((debit_ngn > 0 AND credit_ngn = 0) OR (credit_ngn > 0 AND debit_ngn = 0))
);
CREATE INDEX IF NOT EXISTS vendor_ledger_entries_vendor_idx
  ON vendor_ledger_entries (vendor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS vendor_ledger_entries_reference_idx
  ON vendor_ledger_entries (reference);

CREATE TABLE IF NOT EXISTS vendor_wallet_audit_logs (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  vendor_id UUID REFERENCES users(id) ON DELETE CASCADE,
  actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  reference TEXT,
  ip_address TEXT,
  user_agent TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS vendor_wallet_audit_vendor_idx
  ON vendor_wallet_audit_logs (vendor_id, created_at DESC);

CREATE TABLE IF NOT EXISTS vendor_withdrawals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  bank_account_id UUID NOT NULL REFERENCES vendor_bank_accounts(id) ON DELETE RESTRICT,
  amount_ngn NUMERIC(14, 2) NOT NULL CHECK (amount_ngn > 0),
  fee_ngn NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (fee_ngn >= 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending', 'processing', 'completed', 'failed', 'cancelled', 'reversed'
  )),
  paystack_transfer_code TEXT,
  paystack_reference TEXT,
  failure_reason TEXT,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS vendor_withdrawals_paystack_reference_idx
  ON vendor_withdrawals (paystack_reference) WHERE paystack_reference IS NOT NULL;
CREATE INDEX IF NOT EXISTS vendor_withdrawals_vendor_idx
  ON vendor_withdrawals (vendor_id, requested_at DESC);

CREATE TABLE IF NOT EXISTS vendor_wallet_idempotency (
  key TEXT PRIMARY KEY,
  vendor_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  result JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS vendor_pending_earnings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  gross_ngn NUMERIC(14, 2) NOT NULL CHECK (gross_ngn >= 0),
  fee_ngn NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (fee_ngn >= 0),
  net_ngn NUMERIC(14, 2) NOT NULL CHECK (net_ngn >= 0),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','settled','refunded','disputed','cancelled')),
  eligible_at TIMESTAMPTZ NOT NULL,
  settled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS vendor_pending_earnings_order_vendor_idx
  ON vendor_pending_earnings (order_id, vendor_id);
CREATE INDEX IF NOT EXISTS vendor_pending_earnings_due_idx
  ON vendor_pending_earnings (status, eligible_at);

CREATE OR REPLACE FUNCTION ensure_vendor_wallet()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'approved' THEN
    INSERT INTO vendor_wallet_accounts (vendor_id)
    VALUES (NEW.user_id)
    ON CONFLICT (vendor_id) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS ensure_vendor_wallet_after_approval ON vendor_profiles;
CREATE TRIGGER ensure_vendor_wallet_after_approval
  AFTER INSERT OR UPDATE OF status ON vendor_profiles
  FOR EACH ROW EXECUTE FUNCTION ensure_vendor_wallet();
