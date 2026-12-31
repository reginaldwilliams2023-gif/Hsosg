ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS supabase_user_id UUID;

CREATE INDEX IF NOT EXISTS orders_supabase_user_created_idx
  ON orders (supabase_user_id, created_at DESC)
  WHERE supabase_user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS order_status_history (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending_payment', 'paid', 'cancelled', 'refunded')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS order_status_history_order_created_idx
  ON order_status_history (order_id, created_at, id);

CREATE OR REPLACE FUNCTION record_order_status_history()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO public.order_status_history (order_id, status)
    VALUES (NEW.id, NEW.status);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS orders_record_status_history ON orders;
CREATE TRIGGER orders_record_status_history
  AFTER INSERT OR UPDATE OF status ON orders
  FOR EACH ROW EXECUTE FUNCTION record_order_status_history();