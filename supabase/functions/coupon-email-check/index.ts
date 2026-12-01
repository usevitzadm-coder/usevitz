import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { z } from 'npm:zod@3';
import { isCouponEmailAllowed, normalizeCouponEmail, couponEmailUsageAllowed } from '../_shared/blackweek.ts';

const schema = z.object({ code: z.string().trim().min(1).max(100), email: z.string().trim().email().max(254) });
Deno.serve(async req => {
  const respond = (data: object, status = 200) => new Response(JSON.stringify(data), {
    status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return respond({ error: 'Método não permitido' }, 405);
  try {
    const client = createClient(Deno.env.get('SUPABASE_URL') || '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '');
    const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
    if (!token) return respond({ error: 'Entre na sua conta.' }, 401);
    const { data: { user }, error: authError } = await client.auth.getUser(token);
    if (authError || !user?.email_confirmed_at) return respond({ error: 'Entre na sua conta.' }, 401);
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return respond({ error: 'Informe um código e um e-mail válidos.' }, 400);
    const { code, email } = parsed.data;
    const { data: coupon, error } = await client.from('coupons').select('id, allowed_email, max_uses_per_email, is_active, max_uses, used_count, starts_at, expires_at').eq('code', code.toUpperCase()).maybeSingle();
    if (error) throw error;
    if (!coupon?.is_active || (coupon.starts_at && Date.parse(coupon.starts_at) > Date.now()) || (coupon.expires_at && Date.parse(coupon.expires_at) <= Date.now()) || (coupon.max_uses && coupon.used_count >= coupon.max_uses)) return respond({ allowed: false, error: 'Cupom inválido ou indisponível.' });
    if (!isCouponEmailAllowed(coupon.allowed_email, email)) return respond({ allowed: false, error: 'Cupom não disponível para este e-mail.' });
    const { count, error: countError } = await client.from('coupon_redemptions').select('id', { count: 'exact', head: true }).eq('coupon_id', coupon.id).eq('email', normalizeCouponEmail(email));
    if (countError) throw countError;
    if (!couponEmailUsageAllowed(coupon.max_uses_per_email, count ?? 0)) return respond({ allowed: false, error: 'Este e-mail já atingiu o limite de usos deste cupom.' });
    return respond({ allowed: true });
  } catch {
    return respond({ error: 'Não foi possível validar o cupom.' }, 400);
  }
});