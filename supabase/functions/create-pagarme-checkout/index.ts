import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';

import { campaignPhase, campaignItem, setPairDiscount, paymentTotal, interestFree, calculateCouponDiscountAmount, isCouponEmailAllowed, type CouponDiscountType } from '../_shared/blackweek.ts';
import { verifyEarlyToken } from '../_shared/blackweek-token.ts';


interface CartItem {
  id: string;
  name: string;
  price: number;
  quantity: number;
  size?: string;
  color?: string;
  variant_id?: string;
}

interface CustomerData {
  name: string;
  email: string;
  cpf: string;
  phone: string;
}

interface ShippingData {
  zipCode: string;
  street: string;
  number: string;
  complement?: string;
  neighborhood: string;
  city: string;
  state: string;
}

interface CardData {
  number: string;
  holder_name: string;
  exp_month: number;
  exp_year: number;
  cvv: string;
  installments: number;
  totalWithInterest?: number;
  hasInterest?: boolean;
}

interface CheckoutRequest {
  items: CartItem[];
  customer: CustomerData;
  shipping: ShippingData;
  shippingOption?: {
    id: number;
    name: string;
    price: number;
    delivery_time: number;
  };
  paymentMethod: "credit_card" | "pix" | "boleto" | "free";
  cardData?: CardData;
  giftCardCode?: string;
  giftCardDiscount?: number;
  couponCode?: string;
  couponDiscount?: number;
  blackWeekAccessToken?: string;
  expectedTotal?: number;
}

serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  let couponReservation: string | null = null;
  let paymentRequestStarted = false;
  try {
    const apiKey = Deno.env.get("PAGARME_API_KEY");
    if (!apiKey) {
      throw new Error("PAGARME_API_KEY not configured");
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // Extract user from auth header
    const authHeader = req.headers.get("authorization");
    let userId: string | null = null;
    if (authHeader) {
      const supabaseAnon = createClient(supabaseUrl, Deno.env.get("SUPABASE_ANON_KEY") || "");
      const token = authHeader.replace("Bearer ", "");
      const { data: { user } } = await supabaseAnon.auth.getUser(token);
      userId = user?.id || null;
    }

    const {
      items,
      customer,
      shipping,
      shippingOption,
      paymentMethod,
      cardData,
      giftCardCode,
      giftCardDiscount: clientGiftCardDiscount = 0,
      couponCode,
      blackWeekAccessToken,
      expectedTotal,
    }: CheckoutRequest = await req.json();

    if (!Array.isArray(items) || items.length === 0 || items.length > 100 || items.some(item => !item.id || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 1000)) throw new Error('Carrinho inválido');
    const now = Date.now();
    const earlyAccess = await verifyEarlyToken(blackWeekAccessToken, supabaseServiceKey, now);
    const phase = campaignPhase(now, earlyAccess);
    const campaignActive = phase === 'early' || phase === 'public';

    console.log("Processing Pagar.me checkout:", { paymentMethod, itemsCount: items.length, userId });

    // ===== SERVER-SIDE PRICE VALIDATION =====
    // Fetch real prices from database for all variants
    const variantIds = items.map(item => item.variant_id).filter(Boolean);
    const productIds = items.map(item => item.id);

    // Fetch products with their prices
    const { data: dbProducts, error: productsError } = await supabase
      .from("products")
      .select("id, name, price, is_active, categories(slug)")
      .in("id", productIds);

    if (productsError || !dbProducts) {
      throw new Error("Failed to fetch product prices from database");
    }

    // Validate each item's price against the database
    let subtotal = 0;
    const validatedItems: CartItem[] = [];

    for (const item of items) {
      const dbProduct = dbProducts.find(p => p.id === item.id);
      if (!dbProduct) {
        throw new Error(`Product ${item.id} not found`);
      }
      if (!dbProduct.is_active) {
        throw new Error(`Product ${item.name} is no longer available`);
      }

      // Use the DATABASE price, not the client price
      const serverPrice = Number(dbProduct.price);
      
      if (Math.abs(serverPrice - item.price) > 0.01) {
        console.warn(`Price mismatch for ${item.name}: client=${item.price}, server=${serverPrice}`);
      }

      validatedItems.push({ ...item, price: serverPrice });
      subtotal += serverPrice * item.quantity;
    }

    console.log("Server-validated subtotal:", subtotal);

    // ===== SERVER-SIDE STOCK VALIDATION =====
    // Fetch variant stock and validate availability
    const variantIdsForStock = validatedItems.map(item => item.variant_id).filter(Boolean);
    if (variantIdsForStock.length > 0) {
      const { data: dbVariants, error: variantsError } = await supabase
        .from("product_variants")
        .select("id, stock, product_id, size, color")
        .in("id", variantIdsForStock);

      if (variantsError || !dbVariants) {
        throw new Error("Failed to fetch variant stock from database");
      }

      for (const item of validatedItems) {
        if (!item.variant_id) continue;
        const dbVariant = dbVariants.find(v => v.id === item.variant_id);
        if (!dbVariant) {
          throw new Error(`Variant ${item.variant_id} not found for product ${item.name}`);
        }
        if (dbVariant.stock < item.quantity) {
          const availableMsg = dbVariant.stock === 0 ? "esgotado" : `apenas ${dbVariant.stock} disponível(is)`;
          throw new Error(`Produto "${item.name}" (${dbVariant.color} / ${dbVariant.size}) ${availableMsg}. Ajuste seu carrinho.`);
        }
      }
      console.log("Stock validation passed for all items");
    }

    const campaignItems = validatedItems.map(item => {
      const product = dbProducts.find(product => product.id === item.id);
      const category = product?.categories;
      const slug = Array.isArray(category) ? category[0]?.slug : category?.slug;
      return campaignItem(item.price, item.quantity, slug, product?.name);
    });

    // ===== SERVER-SIDE COUPON VALIDATION =====
    let couponDiscount = 0;
    if (couponCode) {
      const { data: coupon } = await supabase
        .from("coupons")
        .select("*")
        .eq("code", couponCode.toUpperCase().trim())
        .eq("is_active", true)
        .maybeSingle();

      if (coupon) {
        const now = new Date();
        const validStart = !coupon.starts_at || new Date(coupon.starts_at) <= now;
        const validEnd = !coupon.expires_at || new Date(coupon.expires_at) > now;
        const validUses = !coupon.max_uses || coupon.used_count < coupon.max_uses;
        const validMin = !coupon.min_order_value || subtotal >= coupon.min_order_value;
        if (!isCouponEmailAllowed(coupon.allowed_email, customer?.email)) {
          throw new Error('Este cupom é exclusivo para outro endereço de e-mail.');
        }

        if (validStart && validEnd && validUses && validMin) {
          couponDiscount = calculateCouponDiscountAmount(
            { discount_type: coupon.discount_type as CouponDiscountType, discount_value: coupon.discount_value },
            subtotal,
            campaignItems,
          );
        }
      }
    }

    if (couponCode && couponDiscount <= 0) throw new Error('Cupom inválido ou indisponível. Remova o cupom e confira o total.');
    const blackWeekDiscount = setPairDiscount(campaignItems, campaignActive, couponDiscount > 0);
    const merchandiseDiscount = couponDiscount + blackWeekDiscount;

    // ===== SERVER-SIDE GIFT CARD VALIDATION =====
    let giftCardDiscount = 0;
    if (giftCardCode && clientGiftCardDiscount > 0) {
      const normalizedCode = giftCardCode.replace(/[-\s]/g, "").toUpperCase();
      const formattedCode = normalizedCode.match(/.{1,4}/g)?.join("-") || normalizedCode;

      const { data: giftCard } = await supabase
        .from("gift_cards")
        .select("current_balance, is_active, expires_at")
        .eq("code", formattedCode)
        .single();

      if (giftCard && giftCard.is_active && new Date(giftCard.expires_at) > new Date()) {
        giftCardDiscount = Math.min(giftCard.current_balance, Math.max(0, subtotal - merchandiseDiscount));
      }
    }

    const shippingCost = shippingOption?.price || 0;
    const totalDiscounts = giftCardDiscount + merchandiseDiscount;

    // For credit card with interest, use the totalWithInterest from cardData
    const installments = cardData?.installments || 1;
    if (!Number.isInteger(installments) || installments < 1 || installments > 12) throw new Error("Parcelamento inválido");
    const hasInterest = paymentMethod === "credit_card" && !interestFree(Math.max(0, subtotal - totalDiscounts + shippingCost), installments, campaignActive);
    const baseTotal = paymentTotal(subtotal, shippingCost, blackWeekDiscount, couponDiscount, giftCardDiscount).total;
    if (typeof expectedTotal === 'number' && Math.abs(expectedTotal - baseTotal) > 0.01) throw new Error('A promoção ou o total mudou. Atualize seu carrinho antes de pagar.');
    
    // Validate interest calculation server-side
    let total = baseTotal;
    if (hasInterest && cardData && cardData.installments > 1) {
      // Recalculate interest server-side
      const INTEREST_RATE = 0.0299;
      const n = cardData.installments;
      const coefficient = (INTEREST_RATE * Math.pow(1 + INTEREST_RATE, n)) / (Math.pow(1 + INTEREST_RATE, n) - 1);
      const serverInstallmentValue = baseTotal * coefficient;
      const serverTotalWithInterest = serverInstallmentValue * n;
      
      // Allow small rounding difference (max R$0.10)
      if (Math.abs(serverTotalWithInterest - (cardData.totalWithInterest || serverTotalWithInterest)) > 0.10) {
        console.warn(`Interest total mismatch: client=${cardData.totalWithInterest}, server=${serverTotalWithInterest}`);
      }
      total = serverTotalWithInterest;
    }

    const totalInCents = Math.round(total * 100);
    const shippingInCents = Math.round(shippingCost * 100);

    console.log("Server-validated totals:", { subtotal, shippingCost, couponDiscount, giftCardDiscount, baseTotal, total, totalInCents, hasInterest });

    let responseData: any;
    let paymentStatus = "pending";
    let orderStatus = "pending";
    let paymentId: string | null = null;
    let resolvedPaymentMethod = paymentMethod;

    if (couponCode && couponDiscount > 0) {
      const { data, error } = await supabase.rpc('reserve_coupon_use', {
        p_code: couponCode, p_email: customer?.email,
      });
      if (error) throw new Error(error.message);
      couponReservation = data;
    }

    if (totalInCents === 0) {
      paymentStatus = "approved";
      orderStatus = "confirmed";
      resolvedPaymentMethod = "free";
      responseData = {
        orderId: null,
        status: "paid",
        paymentMethod: "free",
        approved: true,
      };
    } else {
      // Prepare items for Pagar.me (using validated server prices)
      // NOTE: Do NOT add shipping here - it goes in the shipping.amount field
      let orderItems = validatedItems.map((item) => ({
        code: item.id,
        description: `${item.name}${item.size ? ` - ${item.size}` : ""}${item.color ? ` - ${item.color}` : ""}`,
        amount: Math.round(item.price * 100),
        quantity: item.quantity,
      }));
      let pagarmeShippingInCents = shippingInCents;

      // Provider item sum must match payment amount after discounts/interest.
      // Original product-level values remain in our order_items for stock and history.
      if (totalDiscounts > 0 || hasInterest) {
        const merchandiseInCents = totalInCents - shippingInCents;
        if (merchandiseInCents > 0) {
          orderItems = [{
            code: 'vitz-order',
            description: validatedItems.map(item => `${item.quantity}x ${item.name}`).join(' · ').slice(0, 250),
            amount: merchandiseInCents,
            quantity: 1,
          }];
        } else {
          orderItems = [{
            code: 'vitz-shipping',
            description: shippingOption?.name || 'Frete',
            amount: totalInCents,
            quantity: 1,
          }];
          pagarmeShippingInCents = 0;
        }
      }

      // Parse phone
      const phoneDigits = customer.phone.replace(/\D/g, "");
      const areaCode = phoneDigits.substring(0, 2);
      const phoneNumber = phoneDigits.substring(2);

      // Build customer object for Pagar.me
      const pagarmeCustomer = {
        name: customer.name,
        email: customer.email,
        document: customer.cpf.replace(/\D/g, ""),
        document_type: "CPF",
        type: "individual",
        phones: {
          mobile_phone: {
            country_code: "55",
            area_code: areaCode,
            number: phoneNumber,
          },
        },
      };

      // Build shipping address
      const shippingAddress = {
        line_1: `${shipping.number}, ${shipping.street}`,
        line_2: shipping.complement || "",
        zip_code: shipping.zipCode.replace(/\D/g, ""),
        city: shipping.city,
        state: shipping.state,
        country: "BR",
      };

      // Build payment object based on method
      let payment: any;
      const externalReference = `order_${Date.now()}`;

      if (paymentMethod === "credit_card" && cardData) {
        payment = {
          payment_method: "credit_card",
          amount: totalInCents,
          credit_card: {
            installments: cardData.installments || 1,
            statement_descriptor: "VITZ",
            card: {
              number: cardData.number.replace(/\D/g, ""),
              holder_name: cardData.holder_name.toUpperCase(),
              exp_month: cardData.exp_month,
              exp_year: cardData.exp_year,
              cvv: cardData.cvv,
              billing_address: shippingAddress,
            },
          },
        };
      } else if (paymentMethod === "pix") {
        payment = {
          payment_method: "pix",
          amount: totalInCents,
          pix: {
            expires_in: 3600,
          },
        };
      } else if (paymentMethod === "boleto") {
        payment = {
          payment_method: "boleto",
          amount: totalInCents,
          boleto: {
            instructions: "Pagar até o vencimento",
            due_at: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString(),
          },
        };
      } else {
        throw new Error("Invalid payment method");
      }

      // Create order in Pagar.me
      const orderBody = {
        items: orderItems,
        customer: pagarmeCustomer,
        shipping: {
          amount: pagarmeShippingInCents,
          description: shippingOption?.name || "Frete",
          address: shippingAddress,
        },
        payments: [payment],
        code: externalReference,
        closed: true,
      };

      console.log("Creating Pagar.me order...");

      paymentRequestStarted = true;
      const pagarmeResponse = await fetch("https://api.pagar.me/core/v5/orders", {
        method: "POST",
        headers: {
          "Authorization": `Basic ${btoa(apiKey + ":")}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(orderBody),
      });

      const responseText = await pagarmeResponse.text();
      console.log("Pagar.me response status:", pagarmeResponse.status);

      if (!pagarmeResponse.ok) {
        paymentRequestStarted = false;
        console.error("Pagar.me error response:", responseText);
        throw new Error(`Pagar.me API error: ${pagarmeResponse.status} - ${responseText}`);
      }

      const pagarmeOrder = JSON.parse(responseText);
      console.log("Pagar.me order created:", pagarmeOrder.id);

      // Get charge details
      const charge = pagarmeOrder.charges?.[0];
      if (!charge) {
        throw new Error("No charge created");
      }
      if (['failed', 'canceled'].includes(charge.status)) {
        paymentRequestStarted = false;
        throw new Error('Pagamento não aprovado. Confira os dados e tente novamente.');
      }

      paymentId = pagarmeOrder.id;
      paymentStatus = charge.status === "paid" ? "approved" : "pending";
      orderStatus = paymentStatus === "approved" ? "confirmed" : "pending";

      // Prepare response based on payment method
      responseData = {
        orderId: pagarmeOrder.id,
        chargeId: charge.id,
        status: charge.status,
        paymentMethod,
      };

      if (paymentMethod === "pix" && charge.last_transaction?.qr_code) {
        responseData.pixQrCode = charge.last_transaction.qr_code;
        responseData.pixQrCodeUrl = charge.last_transaction.qr_code_url;
        responseData.pixExpiresAt = charge.last_transaction.expires_at;
      } else if (paymentMethod === "boleto" && charge.last_transaction?.url) {
        responseData.boletoUrl = charge.last_transaction.url;
        responseData.boletoBarcode = charge.last_transaction.line;
        responseData.boletoDueDate = charge.last_transaction.due_at;
        responseData.boletoPdf = charge.last_transaction.pdf;
      } else if (paymentMethod === "credit_card") {
        responseData.approved = charge.status === "paid";
      }
    }

    // Create order in database (with server-validated values)
    const orderNumber = `VITZ-${Date.now().toString(36).toUpperCase()}`;

    const orderData: any = {
      order_number: orderNumber,
      user_id: userId,
      customer_name: customer.name,
      customer_email: customer.email,
      customer_phone: customer.phone || null,
      customer_document: customer.cpf.replace(/\D/g, "") || null,
      shipping_address: `${shipping.street}, ${shipping.number}${shipping.complement ? ` - ${shipping.complement}` : ""}`,
      shipping_neighborhood: shipping.neighborhood || null,
      shipping_city: shipping.city,
      shipping_state: shipping.state,
      shipping_cep: shipping.zipCode.replace(/\D/g, ""),
      shipping_method: shippingOption?.name || null,
      shipping_cost: shippingCost,
      subtotal: subtotal,
      discount: merchandiseDiscount,
      gift_card_amount: giftCardDiscount,
      total: total,
      status: orderStatus,
      payment_status: paymentStatus,
      payment_method: resolvedPaymentMethod,
      payment_id: paymentId,
      coupon_code: couponCode || null,
    };

    const { data: orderRecord, error: orderError } = await supabase
      .from("orders")
      .insert(orderData)
      .select()
      .single();

    if (orderError) {
      console.error("Error creating order record:", orderError);
      throw new Error('Não foi possível registrar o pedido. Entre em contato com a loja antes de tentar novamente.');
    } else {
      console.log("Order record created:", orderRecord.id);
      if (couponReservation) {
        const { error } = await supabase.from('coupon_redemptions')
          .update({ order_id: orderRecord.id }).eq('id', couponReservation);
        if (error) throw new Error('Não foi possível vincular o uso do cupom ao pedido.');
        couponReservation = null;
      }

      // Create order items (with server-validated prices)
      const orderItemsData = validatedItems.map((item) => ({
        order_id: orderRecord.id,
        product_id: item.id,
        variant_id: item.variant_id || null,
        product_name: item.name,
        variant_info: `${item.color || ""}${item.color && item.size ? " / " : ""}${item.size || ""}` || null,
        quantity: item.quantity,
        unit_price: item.price,
        total_price: item.price * item.quantity,
      }));

      const { error: itemsError } = await supabase
        .from("order_items")
        .insert(orderItemsData);

      if (itemsError) {
        console.error("Error creating order items:", itemsError);
      }

      // ===== STOCK DEDUCTION (after order_items exist) =====
      for (const item of validatedItems) {
        if (!item.variant_id) continue;

        // Fetch current stock then decrement
        const { data: currentVariant } = await supabase
          .from("product_variants")
          .select("stock")
          .eq("id", item.variant_id)
          .single();

        if (currentVariant) {
          await supabase
            .from("product_variants")
            .update({ stock: Math.max(0, currentVariant.stock - item.quantity) })
            .eq("id", item.variant_id);
        }

        // Sync linked bundle/component stocks
        await supabase.rpc("sync_linked_stock", {
          p_variant_id: item.variant_id,
          p_quantity: item.quantity,
        });

        const movementType = paymentStatus === "approved" ? "venda" : "reserva";
        const movementReason = paymentStatus === "approved"
          ? `Venda confirmada - Pedido #${orderNumber}`
          : `Estoque reservado - Pedido #${orderNumber}`;

        await supabase.from("stock_movements").insert({
          variant_id: item.variant_id,
          quantity: item.quantity,
          type: movementType,
          reason: movementReason,
        });
      }
      console.log("Stock deducted for all items");

      responseData.internalOrderId = orderRecord.id;
      responseData.orderNumber = orderNumber;
    }

    // Handle gift card discount if applied
    if (giftCardCode && giftCardDiscount > 0 && orderRecord) {
      const normalizedCode = giftCardCode.replace(/[-\s]/g, "").toUpperCase();
      const formattedCode = normalizedCode.match(/.{1,4}/g)?.join("-") || normalizedCode;
      
      // Deduct from gift card balance
      const { data: gc } = await supabase
        .from("gift_cards")
        .select("id, current_balance")
        .eq("code", formattedCode)
        .single();

      if (gc) {
        await supabase
          .from("gift_cards")
          .update({ current_balance: gc.current_balance - giftCardDiscount })
          .eq("id", gc.id);

        await supabase
          .from("gift_card_transactions")
          .insert({
            gift_card_id: gc.id,
            amount: -giftCardDiscount,
            type: "redemption",
            order_id: orderRecord.id,
            notes: `Used on order ${orderNumber}`,
          });
      }
    }

    // Send order confirmation email
    if (orderRecord) {
      try {
        const orderItemsForEmail = validatedItems.map((item) => ({
          product_name: item.name,
          variant_info: `${item.color || ""}${item.color && item.size ? " / " : ""}${item.size || ""}` || null,
          quantity: item.quantity,
          unit_price: item.price,
          total_price: item.price * item.quantity,
        }));

        await fetch(`${supabaseUrl}/functions/v1/send-email`, {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${supabaseServiceKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            type: "order_confirmation",
            to: customer.email,
            data: {
              order_number: orderNumber,
              customer_name: customer.name,
              subtotal: subtotal,
              shipping_cost: shippingCost,
              discount: merchandiseDiscount,
              gift_card_amount: giftCardDiscount,
              total: total,
              shipping_method: shippingOption?.name || null,
              shipping_address: `${shipping.street}, ${shipping.number}${shipping.complement ? ` - ${shipping.complement}` : ""}`,
              shipping_city: shipping.city,
              shipping_state: shipping.state,
              shipping_cep: shipping.zipCode,
              shipping_neighborhood: shipping.neighborhood,
              coupon_code: couponCode || null,
              items: orderItemsForEmail,
            },
          }),
        });
        console.log("Order confirmation email sent to", customer.email);
      } catch (emailErr) {
        console.error("Failed to send order confirmation email:", emailErr);
      }
    }

    return new Response(JSON.stringify(responseData), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (error: any) {
    // Keep uncertain provider requests reserved: releasing could allow a second discounted charge.
    if (couponReservation && !paymentRequestStarted) {
      const client = createClient(Deno.env.get('SUPABASE_URL') || '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '');
      const { error: releaseError } = await client.rpc('release_coupon_use', { p_redemption_id: couponReservation });
      if (releaseError) console.error('Could not release coupon reservation', releaseError.code);
    }
    console.error("Error creating Pagar.me checkout:", error);
    return new Response(
      JSON.stringify({ error: error.message }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }
});
