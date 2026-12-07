import { createClient } from "npm:@supabase/supabase-js@2";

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

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

async function hmacHex(secret: string, body: Uint8Array) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, body));
  return Array.from(signature, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function constantTimeHexEqual(left: string, right: string) {
  const a = left.toLowerCase().replace(/^sha256=/, "");
  const b = right.toLowerCase();
  if (!a || a.length !== b.length) return false;
  let mismatch = 0;
  for (let index = 0; index < a.length; index++) mismatch |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return mismatch === 0;
}

function plainText(order: Record<string, unknown>, status: string, reference: string) {
  const formatMoney = (value: unknown) => Number(value ?? 0).toLocaleString("en-IN", { style: "currency", currency: "INR" });
  const isCod = order.payment_method === "cod";
  const total = Number(order.payable_amount);
  const upfront = isCod ? Number(order.cod_fee ?? 0) : Number(order.payable_amount);
  const dueOnDelivery = isCod ? Math.max(0, total - Number(order.cod_fee ?? 0)) : 0;
  const address = [order.address_line1, order.address_line2, order.city, order.state, order.postal_code].filter(Boolean).join(", ");
  return [
    `Clash Store order ${String(order.gateway_order_id)}`,
    `Payment status: ${status === "paid" ? "PAID" : status === "cod_pending" ? "COD ADVANCE PAID; BALANCE DUE ON DELIVERY" : "REVIEW NEEDED"}`,
    `Total order amount: ${formatMoney(total)}`,
    isCod ? `COD amount paid by UPI now: ${formatMoney(order.received_amount ?? upfront)}` : `UPI amount received: ${formatMoney(order.received_amount ?? order.payable_amount)}`,
    ...(isCod ? [`Product amount due in cash on delivery: ${formatMoney(dueOnDelivery)}`] : []),
    `Product: ${String(order.product_name)}${order.selected_option ? ` (${String(order.selected_option)})` : ""}`,
    `Quantity: ${String(order.quantity)}`,
    `Customer: ${String(order.customer_name)}`,
    `Customer email: ${String(order.customer_email || "Not provided")}`,
    `Phone: ${String(order.customer_phone)}`,
    `Delivery address: ${address}`,
    `Payment reference: ${reference || "Not provided"}`,
    `Order created: ${String(order.created_at)}`,
    "",
    "Please contact the customer and arrange delivery.",
  ].join("\n");
}

async function sendStoreEmail(order: Record<string, unknown>, status: string, reference: string) {
  const apiKey = Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("RESEND_FROM_EMAIL");
  if (!apiKey || !from) throw new Error("Resend settings are incomplete.");
  const subject = status === "paid"
    ? `Paid order: ${String(order.product_name)}`
    : status === "cod_pending"
    ? `COD order confirmed: ${String(order.product_name)}`
    : `Payment needs review: ${String(order.product_name)}`;
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: ["clashstore26@gmail.com"],
      subject,
      text: plainText(order, status, reference),
    }),
    signal: AbortSignal.timeout(12000),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.id) {
    console.error("Resend email request failed:", response.status, result?.message ?? "unknown error");
    throw new Error("Resend could not send the order email.");
  }
}

function customerSubject(order: Record<string, unknown>, status: string) {
  const orderId = String(order.gateway_order_id);
  if (status === "paid") return `Payment confirmed · Clash Store order ${orderId}`;
  if (status === "cod_pending") return `COD order received · Clash Store order ${orderId}`;
  return `We’re checking your payment · Clash Store order ${orderId}`;
}

function customerPlainText(order: Record<string, unknown>, status: string) {
  const formatMoney = (value: unknown) => Number(value ?? 0).toLocaleString("en-IN", { style: "currency", currency: "INR" });
  const isCod = order.payment_method === "cod";
  const orderTotal = Number(order.payable_amount ?? 0);
  const codFee = Number(order.cod_fee ?? 0);
  const productDue = isCod ? Math.max(0, orderTotal - codFee) : 0;
  const item = `${String(order.product_name)}${order.selected_option ? ` · ${String(order.selected_option)}` : ""} × ${String(order.quantity)}`;
  const paymentUpdate = status === "paid"
    ? `Your UPI payment of ${formatMoney(order.received_amount ?? order.payable_amount)} is confirmed.`
    : status === "cod_pending"
    ? `Your COD order is received. UPI advance paid: ${formatMoney(order.received_amount ?? order.advance_amount ?? codFee)}. Cash due on delivery: ${formatMoney(productDue)}.`
    : `We received your payment notification and are checking it. Please do not pay again unless we contact you.`;
  const deliveryArea = [order.city, order.state, order.postal_code].filter(Boolean).join(", ");
  return [
    `Hi ${String(order.customer_name)},`,
    "",
    status === "review" ? "We’re checking your payment for this order." : "Thank you for shopping with Clash Store.",
    "",
    `Order ID: ${String(order.gateway_order_id)}`,
    `Product: ${item}`,
    `Total order amount: ${formatMoney(orderTotal)}`,
    paymentUpdate,
    deliveryArea ? `Delivery area: ${deliveryArea}` : "",
    "",
    "Keep this email and your order ID for reference. Reply to this email if you need help."
  ].filter(Boolean).join("\n");
}

async function sendCustomerEmail(order: Record<string, unknown>, status: string) {
  const customerEmail = typeof order.customer_email === "string" ? order.customer_email.trim() : "";
  if (!customerEmail) throw new Error("The order has no customer email address.");
  const apiKey = Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("RESEND_FROM_EMAIL");
  if (!apiKey || !from) throw new Error("Resend settings are incomplete.");
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to: [customerEmail], subject: customerSubject(order, status), text: customerPlainText(order, status) }),
    signal: AbortSignal.timeout(12000),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.id) {
    console.error("Resend customer email request failed:", response.status, result?.message ?? "unknown error");
    throw new Error("Resend could not send the customer email.");
  }
}

Deno.serve(async (request) => {
  if (request.method !== "POST") return json({ error: "Use POST." }, 405);

  const apiKey = Deno.env.get("FAMGATEWAY_API_KEY");
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const supabaseKey = getSupabaseSecretKey();
  if (!apiKey || !supabaseUrl || !supabaseKey) {
    console.error("Webhook configuration is incomplete.");
    return json({ error: "Webhook is not configured." }, 503);
  }

  const rawBody = new Uint8Array(await request.arrayBuffer());
  const receivedSignature = request.headers.get("x-famgateway-signature") ?? "";
  const expectedSignature = await hmacHex(apiKey, rawBody);
  if (!constantTimeHexEqual(receivedSignature, expectedSignature)) return json({ error: "Invalid signature." }, 401);

  let event: Record<string, unknown>;
  try {
    event = JSON.parse(new TextDecoder().decode(rawBody));
  } catch {
    return json({ error: "Invalid JSON." }, 400);
  }

  // FamGateway's dashboard test event is signed but has no matching store order.
  // Acknowledge it only after verifying the signature above.
  if (event.is_test === true) return json({ received: true, test: true });

  const gatewayOrderId = typeof event.order_id === "string" ? event.order_id : "";
  const isSuccess = event.event === "payment.success" || event.status === "success";
  if (!isSuccess) return json({ received: true, ignored: true });
  if (!gatewayOrderId) return json({ error: "Missing order ID." }, 400);

  const db = createClient(supabaseUrl, supabaseKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const { data: found, error: findError } = await db.from("orders").select("*").eq("gateway_order_id", gatewayOrderId).maybeSingle();
  if (findError || !found) {
    console.error("Could not find the matching order.");
    return json({ error: "Order not found." }, 500);
  }

  const reference = typeof event.utr === "string" ? event.utr : typeof event.transaction_id === "string" ? event.transaction_id : "";
  const paidAmount = Number(event.payable_amount ?? event.amount);
  const isCod = found.payment_method === "cod";
  const expectedAmount = isCod ? Number(found.advance_amount ?? found.cod_fee) : Number(found.payable_amount);
  const matchesAmount = Number.isFinite(paidAmount) && Math.round(paidAmount * 100) === Math.round(expectedAmount * 100);
  const desiredStatus = matchesAmount ? (isCod ? "cod_pending" : "paid") : "review";
  let order = found as Record<string, unknown>;

  const cancelledBeforePayment = order.status === "cancelled" && !order.paid_at;
  if (order.status === "pending" || cancelledBeforePayment) {
    const updates: Record<string, unknown> = {
      status: cancelledBeforePayment ? "review" : desiredStatus,
      payment_reference: reference || null,
      received_amount: Number.isFinite(paidAmount) ? paidAmount : null,
    };
    if (desiredStatus === "paid") updates.paid_at = new Date().toISOString();
    if (desiredStatus === "cod_pending" && matchesAmount) updates.paid_at = new Date().toISOString();
    const { data: updated, error: updateError } = await db.from("orders").update(updates).eq("id", order.id).eq("status", order.status).select("*").maybeSingle();
    if (updateError) {
      console.error("Could not update the order payment status.");
      return json({ error: "Could not update order." }, 500);
    }
    if (updated) order = updated as Record<string, unknown>;
    else {
      const { data: latest, error: latestError } = await db.from("orders").select("*").eq("id", order.id).maybeSingle();
      if (latestError || !latest) return json({ error: "Could not reload order." }, 500);
      order = latest as Record<string, unknown>;
    }
  }

  if (order.status !== "paid" && order.status !== "review" && order.status !== "cod_pending") return json({ received: true, ignored: true });

  const orderStatus = String(order.status);
  const paymentReference = reference || String(order.payment_reference ?? "");
  let storeEmailSent = Boolean(order.email_sent_at);
  let customerEmailSent = Boolean(order.customer_email_sent_at);

  if (!storeEmailSent) {
    try {
      await sendStoreEmail(order, orderStatus, paymentReference);
      const sentAt = new Date().toISOString();
      const { error: emailUpdateError } = await db.from("orders").update({ email_sent_at: sentAt }).eq("id", order.id);
      if (emailUpdateError) throw new Error("Could not record the store email notification.");
      storeEmailSent = true;
    } catch (error) {
      console.error("Store order email notification failed:", error instanceof Error ? error.message : "unknown error");
    }
  }

  if (!customerEmailSent && typeof order.customer_email === "string" && order.customer_email.trim()) {
    try {
      await sendCustomerEmail(order, orderStatus);
      const sentAt = new Date().toISOString();
      const { error: emailUpdateError } = await db.from("orders").update({ customer_email_sent_at: sentAt }).eq("id", order.id);
      if (emailUpdateError) throw new Error("Could not record the customer email notification.");
      customerEmailSent = true;
    } catch (error) {
      console.error("Customer order email notification failed:", error instanceof Error ? error.message : "unknown error");
    }
  }

  return json({ received: true, status: orderStatus, store_email_sent: storeEmailSent, customer_email_sent: customerEmailSent });
});

Filter files
