import { createClient } from "npm:@supabase/supabase-js@2";

const SITE_ORIGIN =
  Deno.env.get("STORE_ORIGIN") ?? "https://clashstore26-cyber.github.io";

const corsHeaders = {
  "Access-Control-Allow-Origin": SITE_ORIGIN,
  "Access-Control-Allow-Headers":
    "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Max-Age": "86400",
  "Vary": "Origin",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function getSupabaseSecretKey() {
  const keysText = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (keysText) {
    try {
      const keys = JSON.parse(keysText);
      if (keys.default) return keys.default as string;
    } catch {
      // Fall through to the legacy injected key when available.
    }
  }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
}

function readText(value: unknown, maxLength: number) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") return json({ error: "Use POST." }, 405);

  const origin = request.headers.get("origin");
  if (origin !== SITE_ORIGIN) {
    return json({ error: "This store address is not allowed." }, 403);
  }

  try {
    const body = await request.json();
    const productId = readText(body?.productId, 64);
    const quantity = Number(body?.quantity);
    const selectedOption = readText(body?.selectedOption, 120);
    const customerName = readText(body?.customerName, 100);
    const customerPhone = readText(body?.customerPhone, 20).replace(/\D/g, "");
    const addressLine1 = readText(body?.addressLine1, 180);
    const addressLine2 = readText(body?.addressLine2, 180);
    const city = readText(body?.city, 80);
    const state = readText(body?.state, 80);
    const postalCode = readText(body?.postalCode, 6);

    if (!/^[0-9a-f-]{36}$/i.test(productId)) {
      return json({ error: "Please choose a valid product." }, 400);
    }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) {
      return json({ error: "Choose a quantity from 1 to 10." }, 400);
    }
    if (customerName.length < 2) return json({ error: "Enter your name." }, 400);
    if (!/^[6-9]\d{9}$/.test(customerPhone)) {
      return json({ error: "Enter a valid 10-digit mobile number." }, 400);
    }
    if (
      addressLine1.length < 5 ||
      city.length < 2 ||
      state.length < 2 ||
      !/^\d{6}$/.test(postalCode)
    ) {
      return json({
        error: "Check the delivery address, city, state, and 6-digit PIN code.",
      }, 400);
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseKey = getSupabaseSecretKey();
    const gatewayKey = Deno.env.get("FAMGATEWAY_API_KEY");

    if (!supabaseUrl || !supabaseKey || !gatewayKey) {
      console.error("Checkout configuration is incomplete.");
      return json({
        error: "Online checkout is being set up. Please contact the store.",
      }, 503);
    }

    const db = createClient(supabaseUrl, supabaseKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const remoteIp = (
      request.headers.get("cf-connecting-ip") ??
      request.headers.get("x-forwarded-for")?.split(",")[0] ??
      ""
    ).trim();

    if (remoteIp) {
      const digest = new Uint8Array(
        await crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode(remoteIp),
        ),
      );
      const ipHash = Array.from(
        digest,
        (byte) => byte.toString(16).padStart(2, "0"),
      ).join("");

      const { data: allowed, error: rateError } = await db.rpc(
        "allow_checkout_attempt",
        { p_ip_hash: ipHash },
      );

      if (rateError) {
        console.error("Checkout rate limit could not be checked.");
        return json({ error: "Online checkout is temporarily unavailable." }, 503);
      }
      if (!allowed) {
        return json({
          error: "Too many checkout attempts. Please wait a few minutes and try again.",
        }, 429);
      }
    }

    const { data: product, error: productError } = await db
      .from("products")
      .select("id,name,category,price,available,sizes,variants")
      .eq("id", productId)
      .maybeSingle();

    if (productError) {
      console.error("Product lookup failed:", {
        code: productError.code ?? null,
        message: productError.message ?? null,
        details: productError.details ?? null,
        hint: productError.hint ?? null,
        productId,
      });
      return json({
        error: "Product lookup failed.",
        code: productError.code,
        message: productError.message,
      }, 500);
    }

    if (!product) {
      console.error("No product row matched the checkout request.", {
        productId,
      });
      return json({ error: "That product is no longer available." }, 404);
    }

    if (!product.available) {
      return json({ error: "That product is currently unavailable." }, 409);
    }

    const options = [
      ...(Array.isArray(product.sizes) ? product.sizes : []),
      ...(Array.isArray(product.variants) ? product.variants : []),
    ];

    if (options.length && !options.includes(selectedOption)) {
      return json({ error: "Choose a valid size or option." }, 400);
    }
    if (!options.length && selectedOption) {
      return json({ error: "That option is not available." }, 400);
    }

    const unitPrice = Number(product.price);
    const totalAmount = Math.round(unitPrice * quantity * 100) / 100;

    if (!Number.isFinite(unitPrice) || unitPrice <= 0 || totalAmount > 200000) {
      return json({
        error: "This order amount can’t be checked out online. Contact the store.",
      }, 400);
    }

    let returnUrl: URL;
    try {
      returnUrl = new URL(
        Deno.env.get("STORE_URL") ??
          "https://clashstore26-cyber.github.io/clash-store/",
      );
      if (returnUrl.protocol !== "https:") {
        throw new Error("HTTPS is required.");
      }
      returnUrl.searchParams.set("payment", "return");
    } catch {
      return json({ error: "The store return address is not configured." }, 503);
    }

    const gatewayResponse = await fetch(
      "https://famgateway.in/api/create-order",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json",
          "X-Api-Key": gatewayKey,
        },
        body: JSON.stringify({
          amount: totalAmount,
          customer_name: customerName,
          redirect_url: returnUrl.toString(),
        }),
        signal: AbortSignal.timeout(12000),
      },
    );

    const gatewayResult = await gatewayResponse.json().catch(() => null);
    const gatewayOrder = gatewayResult?.data;
    const checkoutUrl = typeof gatewayOrder?.checkout_url === "string"
      ? new URL(gatewayOrder.checkout_url)
      : null;

    if (
      !gatewayResponse.ok ||
      gatewayResult?.status !== "success" ||
      !gatewayOrder?.order_id ||
      !checkoutUrl ||
      checkoutUrl.protocol !== "https:" ||
      checkoutUrl.hostname !== "famgateway.in"
    ) {
      console.error("FamGateway did not create a valid checkout.");
      return json({
        error: "Payment checkout is temporarily unavailable. Please try again.",
      }, 502);
    }

    const payableAmount = Number(
      gatewayOrder.payable_amount ?? gatewayOrder.amount,
    );

    if (!Number.isFinite(payableAmount) || payableAmount <= 0) {
      return json({ error: "Payment checkout returned an invalid amount." }, 502);
    }

    const { error: insertError } = await db.from("orders").insert({
      gateway_order_id: String(gatewayOrder.order_id),
      product_id: product.id,
      product_name: product.name,
      product_category: product.category,
      unit_price: unitPrice,
      quantity,
      selected_option: selectedOption,
      total_amount: totalAmount,
      payable_amount: payableAmount,
      customer_name: customerName,
      customer_phone: customerPhone,
      address_line1: addressLine1,
      address_line2: addressLine2,
      city,
      state,
      postal_code: postalCode,
      status: "pending",
    });

    if (insertError) {
      console.error("Could not save the pending store order.");
      return json({ error: "We couldn’t save your order. Please try again." }, 500);
    }

    return json({ checkout_url: checkoutUrl.toString() });
  } catch (error) {
    console.error(
      "Checkout request failed:",
      error instanceof Error ? error.message : "unknown error",
    );
    return json({
      error: "Checkout could not start. Please try again or contact the store.",
    }, 500);
  }
});