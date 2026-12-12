import { NextResponse } from "next/server";

import { OrderStockError, submitAdvantShopOrder } from "@/lib/advantshop/orders";
import { isAdvantShopConfigured } from "@/lib/advantshop/config";
import type { CartItem } from "@/lib/cart";
import {
  getOrderDeliveryFee,
  NIGHT_DELIVERY_LABEL,
  validateCheckoutForm,
  type CheckoutFormData,
} from "@/lib/checkout";
import {
  sendOrderConfirmationEmail,
  sendOrderManagerNotifyEmail,
} from "@/lib/order-email";
import { sendStaffAlert } from "@/lib/staff-alert/send";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type CreateOrderRequest = {
  customer: CheckoutFormData;
  items: CartItem[];
  subtotal?: number;
  citySlug?: string;
  nightDelivery?: boolean;
};

export async function POST(request: Request) {
  let body: CreateOrderRequest;

  try {
    body = (await request.json()) as CreateOrderRequest;
  } catch {
    return NextResponse.json({ error: "Некорректный запрос" }, { status: 400 });
  }

  if (!body?.customer || !Array.isArray(body.items) || body.items.length === 0) {
    return NextResponse.json({ error: "Корзина пуста" }, { status: 400 });
  }
  if (body.items.some((item) => !item || !Number.isSafeInteger(item.id) || item.id <= 0 ||
    !Number.isSafeInteger(item.quantity) || item.quantity <= 0)) {
    return NextResponse.json({ error: "Некорректное количество товара" }, { status: 400 });
  }

  const customer: CheckoutFormData = {
    name: body.customer.name?.trim() ?? "",
    phone: body.customer.phone?.trim() ?? "",
    email: body.customer.email?.trim() ?? "",
    city: body.customer.city?.trim() ?? "",
    address: body.customer.address?.trim() ?? "",
    comment: body.customer.comment?.trim() ?? "",
  };

  const validationError = validateCheckoutForm(customer);
  if (validationError) {
    return NextResponse.json({ error: validationError }, { status: 400 });
  }

  if (!isAdvantShopConfigured()) {
    return NextResponse.json(
      { error: "Интеграция с AdvantShop не настроена" },
      { status: 503 }
    );
  }

  const subtotal =
    typeof body.subtotal === "number"
      ? body.subtotal
      : body.items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const nightDelivery = Boolean(body.nightDelivery);
  const deliveryFee = getOrderDeliveryFee(customer.city, nightDelivery);
  const total = subtotal + deliveryFee;

  const customerWithNightNote: CheckoutFormData = nightDelivery
    ? {
        ...customer,
        comment: [customer.comment, `${NIGHT_DELIVERY_LABEL} — выбрано клиентом`]
          .filter(Boolean)
          .join("\n\n"),
      }
    : customer;

  try {
    const advantshop = await submitAdvantShopOrder({
      customer: customerWithNightNote,
      items: body.items,
      deliveryFee,
      citySlug: body.citySlug?.trim() || undefined,
    });

    const orderNumber = advantshop.advantshopOrderNumber!;

    const emailPayload = {
      orderNumber,
      customer: customerWithNightNote,
      items: body.items,
      subtotal,
      deliveryFee,
      total,
      citySlug: body.citySlug?.trim() || undefined,
    };

    let emailSent = false;
    if (customer.email) {
      try {
        emailSent = await sendOrderConfirmationEmail(emailPayload);
        if (!emailSent) {
          console.warn(
            `Order ${orderNumber}: confirmation email not sent (SMTP not configured on server)`
          );
        }
      } catch (emailError) {
        console.error("Order confirmation email error:", emailError);
      }
    }

    let managersNotified = false;
    try {
      managersNotified = await sendOrderManagerNotifyEmail(emailPayload);
      if (!managersNotified) {
        console.warn(
          `Order ${orderNumber}: manager notify not sent (ORDER_NOTIFY_EMAIL / SMTP)`
        );
      }
    } catch (notifyError) {
      console.error("Order manager notify email error:", notifyError);
    }

    const alertResult = await sendStaffAlert({
      title: "🚨 Новый заказ в ШАРОДУВЫ!",
      body: `Заказ №${orderNumber} на сумму ${total} ₽`,
      orderId: String(orderNumber),
    }).catch((alertError) => {
      console.error("Staff alert error:", alertError);
      return null;
    });

    if (alertResult && !alertResult.ok) {
      console.warn(`Order ${orderNumber}: staff alert failed`, alertResult);
    } else if (alertResult?.errors?.length) {
      console.warn(`Order ${orderNumber}: staff alert notes`, alertResult.errors);
    }

    return NextResponse.json({
      id: orderNumber,
      advantshopOrderId: advantshop.advantshopOrderId,
      deliveryFee,
      total,
      emailSent,
      managersNotified,
      staffAlertSent: Boolean(alertResult?.ok && (alertResult.sent > 0 || alertResult.total === 0)),
    });
  } catch (error) {
    if (error instanceof OrderStockError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    console.error("Order error:", error);
    const message =
      error instanceof Error ? error.message : "Не удалось оформить заказ";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
