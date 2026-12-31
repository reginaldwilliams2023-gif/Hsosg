CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL DEFAULT '' CHECK (char_length(display_name) BETWEEN 0 AND 80),
  avatar_url TEXT,
  account_role TEXT NOT NULL DEFAULT 'customer'
    CHECK (account_role IN ('customer', 'vendor', 'admin')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.vendor_applications (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  business_name TEXT NOT NULL CHECK (char_length(business_name) BETWEEN 2 AND 120),
  status TEXT NOT NULL DEFAULT 'pending_review'
    CHECK (status IN ('pending_review', 'approved', 'rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.saved_products (
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL CHECK (char_length(product_id) BETWEEN 1 AND 100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, product_id)
);

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'profiles_set_updated_at'
      AND tgrelid = 'public.profiles'::regclass
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER profiles_set_updated_at
      BEFORE UPDATE ON public.profiles
      FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'vendor_applications_set_updated_at'
      AND tgrelid = 'public.vendor_applications'::regclass
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER vendor_applications_set_updated_at
      BEFORE UPDATE ON public.vendor_applications
      FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
  END IF;
END $$;

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vendor_applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.saved_products ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.profiles FROM anon, authenticated;
REVOKE ALL ON TABLE public.vendor_applications FROM anon, authenticated;
REVOKE ALL ON TABLE public.saved_products FROM anon, authenticated;

GRANT SELECT ON TABLE public.profiles TO authenticated;
GRANT UPDATE (display_name, avatar_url) ON TABLE public.profiles TO authenticated;
GRANT SELECT, INSERT (user_id, business_name), UPDATE (business_name)
  ON TABLE public.vendor_applications TO authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.saved_products TO authenticated;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'profiles' AND policyname = 'profiles_select_own'
  ) THEN
    CREATE POLICY profiles_select_own ON public.profiles
      FOR SELECT TO authenticated USING ((SELECT auth.uid()) = id);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'profiles' AND policyname = 'profiles_update_own'
  ) THEN
    CREATE POLICY profiles_update_own ON public.profiles
      FOR UPDATE TO authenticated
      USING ((SELECT auth.uid()) = id)
      WITH CHECK ((SELECT auth.uid()) = id);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'vendor_applications' AND policyname = 'vendor_applications_select_own'
  ) THEN
    CREATE POLICY vendor_applications_select_own ON public.vendor_applications
      FOR SELECT TO authenticated USING ((SELECT auth.uid()) = user_id);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'vendor_applications' AND policyname = 'vendor_applications_insert_own'
  ) THEN
    CREATE POLICY vendor_applications_insert_own ON public.vendor_applications
      FOR INSERT TO authenticated
      WITH CHECK ((SELECT auth.uid()) = user_id AND status = 'pending_review');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'vendor_applications' AND policyname = 'vendor_applications_update_own_pending'
  ) THEN
    CREATE POLICY vendor_applications_update_own_pending ON public.vendor_applications
      FOR UPDATE TO authenticated
      USING ((SELECT auth.uid()) = user_id AND status = 'pending_review')
      WITH CHECK ((SELECT auth.uid()) = user_id AND status = 'pending_review');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'saved_products' AND policyname = 'saved_products_select_own'
  ) THEN
    CREATE POLICY saved_products_select_own ON public.saved_products
      FOR SELECT TO authenticated USING ((SELECT auth.uid()) = user_id);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'saved_products' AND policyname = 'saved_products_insert_own'
  ) THEN
    CREATE POLICY saved_products_insert_own ON public.saved_products
      FOR INSERT TO authenticated WITH CHECK ((SELECT auth.uid()) = user_id);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'saved_products' AND policyname = 'saved_products_delete_own'
  ) THEN
    CREATE POLICY saved_products_delete_own ON public.saved_products
      FOR DELETE TO authenticated USING ((SELECT auth.uid()) = user_id);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  profile_name TEXT;
  requested_type TEXT;
  requested_business TEXT;
BEGIN
  profile_name := COALESCE(NULLIF(btrim(NEW.raw_user_meta_data ->> 'display_name'), ''), 'Velmora member');
  IF char_length(profile_name) > 80 THEN
    profile_name := left(profile_name, 80);
  END IF;
  INSERT INTO public.profiles (id, display_name, account_role)
  VALUES (NEW.id, profile_name, 'customer')
  ON CONFLICT (id) DO NOTHING;

  requested_type := NEW.raw_user_meta_data ->> 'account_type';
  requested_business := btrim(COALESCE(NEW.raw_user_meta_data ->> 'business_name', ''));
  IF requested_type = 'vendor' AND char_length(requested_business) BETWEEN 2 AND 120 THEN
    INSERT INTO public.vendor_applications (user_id, business_name)
    VALUES (NEW.id, requested_business)
    ON CONFLICT (user_id) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_new_auth_user() FROM PUBLIC, anon, authenticated;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'on_auth_user_created_velmora'
      AND tgrelid = 'auth.users'::regclass
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER on_auth_user_created_velmora
      AFTER INSERT ON auth.users
      FOR EACH ROW EXECUTE FUNCTION public.handle_new_auth_user();
  END IF;
END $$;
