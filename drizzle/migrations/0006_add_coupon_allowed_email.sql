ALTER TABLE public.coupons
ADD COLUMN IF NOT EXISTS allowed_email TEXT;