ALTER TABLE public.coupons ADD COLUMN max_uses_per_email integer CHECK (max_uses_per_email > 0);
CREATE TABLE public.coupon_redemptions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), coupon_id uuid NOT NULL REFERENCES public.coupons(id) ON DELETE CASCADE, email text NOT NULL, order_id uuid UNIQUE REFERENCES public.orders(id), created_at timestamptz NOT NULL DEFAULT now());
GRANT ALL ON public.coupon_redemptions TO service_role;
ALTER TABLE public.coupon_redemptions ENABLE ROW LEVEL SECURITY;
CREATE INDEX coupon_redemptions_email_idx ON public.coupon_redemptions(coupon_id,email);
INSERT INTO public.coupon_redemptions(coupon_id,email,order_id,created_at) SELECT c.id, lower(trim(o.customer_email)),o.id,o.created_at FROM public.orders o JOIN public.coupons c ON upper(trim(o.coupon_code))=c.code WHERE o.customer_email IS NOT NULL;
CREATE OR REPLACE FUNCTION public.reserve_coupon_use(p_code text,p_email text) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE c public.coupons; normalized_email text:=lower(trim(p_email)); redemption_id uuid;
BEGIN
SELECT * INTO c FROM public.coupons WHERE code=upper(trim(p_code)) FOR UPDATE;
IF NOT FOUND OR NOT c.is_active OR (c.starts_at IS NOT NULL AND c.starts_at>now()) OR (c.expires_at IS NOT NULL AND c.expires_at<=now()) THEN RAISE EXCEPTION 'Cupom inválido ou indisponível.'; END IF;
IF normalized_email IS NULL OR normalized_email !~ '^[^[:space:]@,;]+@[^[:space:]@,;]+\.[^[:space:]@,;]+$' THEN RAISE EXCEPTION 'Informe um e-mail válido para usar o cupom.'; END IF;
IF nullif(trim(c.allowed_email),'') IS NOT NULL AND NOT EXISTS(SELECT 1 FROM regexp_split_to_table(lower(c.allowed_email), E'[,;\\n\\r]+') a WHERE trim(a)=normalized_email) THEN RAISE EXCEPTION 'Cupom não disponível para este e-mail.'; END IF;
IF c.max_uses IS NOT NULL AND c.used_count>=c.max_uses THEN RAISE EXCEPTION 'Cupom esgotado.'; END IF;
IF c.max_uses_per_email IS NOT NULL AND (SELECT count(*) FROM public.coupon_redemptions WHERE coupon_id=c.id AND email=normalized_email)>=c.max_uses_per_email THEN RAISE EXCEPTION 'Este e-mail já atingiu o limite de usos deste cupom.'; END IF;
INSERT INTO public.coupon_redemptions(coupon_id,email) VALUES(c.id,normalized_email) RETURNING id INTO redemption_id;
UPDATE public.coupons SET used_count=used_count+1 WHERE id=c.id;
RETURN redemption_id;
END $$;
REVOKE ALL ON FUNCTION public.reserve_coupon_use(text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_coupon_use(text,text) TO service_role;
CREATE OR REPLACE FUNCTION public.release_coupon_use(p_redemption_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE cid uuid;
BEGIN
SELECT coupon_id INTO cid FROM public.coupon_redemptions WHERE id=p_redemption_id;
IF cid IS NULL THEN RETURN; END IF;
PERFORM 1 FROM public.coupons WHERE id=cid FOR UPDATE;
DELETE FROM public.coupon_redemptions WHERE id=p_redemption_id AND order_id IS NULL RETURNING coupon_id INTO cid;
IF cid IS NOT NULL THEN UPDATE public.coupons SET used_count=greatest(0,used_count-1) WHERE id=cid; END IF;
END $$;
REVOKE ALL ON FUNCTION public.release_coupon_use(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.release_coupon_use(uuid) TO service_role;