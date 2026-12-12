import { createHash, randomUUID } from "node:crypto";

import type { CartItem } from "@/lib/cart";
import type { CheckoutFormData } from "@/lib/checkout";
import { formatAdvantShopPhone } from "@/lib/checkout";
import { fetchAdvantShopProducts, findAdvantShopProductById } from "@/lib/advantshop/catalog";
import { advantshopFetch } from "./client";
import { isAdvantShopConfigured } from "./config";
import type { AdvantShopOrderAddResponse } from "./types";

type AdvantShopOrderItem = {
  ArtNo: string;
  Name: string;
  Price: number;
  Amount: number;
};

type AdvantShopOrderPayload = {
  OrderCustomer: {
    /** GUID покупателя — внешний код контрагента для обмена с МойСклад */
    CustomerId: string;
    FirstName: string;
    LastName?: string;
    Phone: string;
    Email?: string;
    City?: string;
    Street?: string;
    Apartment?: string;
    Country?: string;
  };
  Number?: string;
  OrderSource: string;
  Currency: string;
  CustomerComment?: string;
  ShippingName: string;
  PaymentName?: string;
  ShippingCost: number;
  CheckOrderItemExist: boolean;
  CheckOrderItemAvailable: boolean;
  SkipBusinessProcessesAfterCreatingOrder?: boolean;
  OrderItems: AdvantShopOrderItem[];
};

export type SubmitStorefrontOrderInput = {
  customer: CheckoutFormData;
  items: CartItem[];
  deliveryFee: number;
  /** Slug региона с сайта (zhukovskiy, ramenskoe, …) */
  citySlug?: string;
};

export type SubmitStorefrontOrderResult = {
  advantshopOrderId?: number;
  advantshopOrderNumber?: string;
};

export class OrderStockError extends Error {}

const EMPTY_CUSTOMER_GUID = "00000000-0000-0000-0000-000000000000";

/**
 * Стабильный CustomerId (GUID) для AdvantShop / МойСклад.
 * Один телефон → один контрагент; без ID AdvantShop шлёт нулевой GUID и все заказы
 * склеиваются в одну карточку контрагента.
 */
export function buildAdvantShopCustomerId(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 10) {
    return randomUUID();
  }

  const hash = createHash("sha1")
    .update("sharoduwi.ru:customer:")
    .update(digits)
    .digest();

  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x50; // UUID version 5
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant

  const hex = bytes.toString("hex");
  const guid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;

  if (guid === EMPTY_CUSTOMER_GUID) {
    return randomUUID();
  }

  return guid;
}

function formatAdvantShopErrors(errors: string | string[] | undefined): string {
  if (Array.isArray(errors)) return errors.join(", ");
  return errors ?? "Не удалось создать заказ в AdvantShop";
}

function splitCustomerName(fullName: string): { firstName: string; lastName?: string } {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { firstName: "Покупатель" };
  return {
    firstName: parts[0],
    lastName: parts.length > 1 ? parts.slice(1).join(" ") : undefined,
  };
}

async function resolveArtNo(item: CartItem): Promise<string> {
  if (item.artNo?.trim()) return item.artNo.trim();

  const product = await findAdvantShopProductById(item.id);
  if (product?.artNo?.trim()) return product.artNo.trim();

  throw new Error(`Не найден артикул AdvantShop для товара «${item.name}». Обновите корзину.`);
}

function buildCustomerComment(input: SubmitStorefrontOrderInput): string | undefined {
  const parts: string[] = [];
  if (input.customer.comment?.trim()) {
    parts.push(input.customer.comment.trim());
  }
  if (input.customer.city?.trim()) {
    parts.push(`Населённый пункт: ${input.customer.city.trim()}`);
  }
  if (input.citySlug?.trim()) {
    parts.push(`Регион сайта (slug): ${input.citySlug.trim()}`);
  }
  return parts.length > 0 ? parts.join("\n\n") : undefined;
}

function buildOrderPayload(
  input: SubmitStorefrontOrderInput,
  orderItems: AdvantShopOrderItem[],
  checkAvailability: boolean
): AdvantShopOrderPayload {
  const { firstName, lastName } = splitCustomerName(input.customer.name);
  const phone = formatAdvantShopPhone(input.customer.phone);
  const email = input.customer.email?.trim();
  const customerComment = buildCustomerComment(input);
  const customerId = buildAdvantShopCustomerId(phone);

  return {
    OrderCustomer: {
      CustomerId: customerId,
      FirstName: firstName,
      LastName: lastName,
      Phone: phone,
      ...(email ? { Email: email } : {}),
      Country: "Россия",
      City: input.customer.city?.trim() || "Жуковский",
      Street: input.customer.address?.trim() || "Самовывоз / уточнить при звонке",
    },
    OrderSource: input.citySlug
      ? `${process.env.ADVANTSHOP_ORDER_SOURCE?.trim() || "sharoduwi.ru"} · ${input.citySlug}`
      : process.env.ADVANTSHOP_ORDER_SOURCE?.trim() || "sharoduwi.ru",
    Currency: "RUB",
    CustomerComment: customerComment,
    ShippingName: "Доставка по согласованию",
    PaymentName: "Согласование при звонке",
    ShippingCost: input.deliveryFee,
    CheckOrderItemExist: true,
    CheckOrderItemAvailable: checkAvailability,
    SkipBusinessProcessesAfterCreatingOrder: false,
    OrderItems: orderItems,
  };
}

export async function submitAdvantShopOrder(
  input: SubmitStorefrontOrderInput
): Promise<SubmitStorefrontOrderResult> {
  if (!isAdvantShopConfigured()) {
    throw new Error("AdvantShop не настроен на сервере");
  }

  // POST /api/catalog запрашивает остатки напрямую, без кэша витрины.
  const inventory = await fetchAdvantShopProducts({ collection: "pirotekhnika" });
  const inventoryById = new Map(inventory.map((product) => [product.id, product]));
  const inventoryByArticle = new Map(
    inventory.flatMap((product) =>
      product.artNo ? [[product.artNo.toLowerCase(), product] as const] : []
    )
  );
  const orderedAmounts = new Map<string, number>();
  const orderItems: AdvantShopOrderItem[] = [];

  for (const item of input.items) {
    const knownProduct = inventoryById.get(item.id);
    const requestedArticle = item.artNo?.trim().toLowerCase();
    if (knownProduct && requestedArticle && requestedArticle !== knownProduct.artNo?.toLowerCase()) {
      throw new OrderStockError(`«${knownProduct.name}»: товар обновился. Обновите корзину.`);
    }
    const artNo = knownProduct?.artNo ?? (await resolveArtNo(item));
    const article = artNo.toLowerCase();
    const stockProduct = knownProduct ?? inventoryByArticle.get(article);
    if (item.collectionSlug === "pirotekhnika" && !stockProduct) {
      throw new OrderStockError(`«${item.name}» больше недоступен для заказа. Обновите корзину.`);
    }
    if (stockProduct) {
      const quantity = (orderedAmounts.get(article) ?? 0) + item.quantity;
      const available = stockProduct.stockLimit ?? 0;
      if (!stockProduct.artNo || quantity > available) {
        throw new OrderStockError(`«${stockProduct.name}»: в наличии ${available} шт. Измените количество в корзине.`);
      }
      orderedAmounts.set(article, quantity);
    }
    orderItems.push({
      ArtNo: artNo,
      Name: item.name,
      Price: item.price,
      Amount: item.quantity,
    });
  }

  const payload = buildOrderPayload(input, orderItems, orderedAmounts.size > 0);
  return postAdvantShopOrder(payload);
}

async function postAdvantShopOrder(
  payload: AdvantShopOrderPayload,
  baseUrl?: string
): Promise<SubmitStorefrontOrderResult> {
  const response = await advantshopFetch<AdvantShopOrderAddResponse>(
    "/api/order/add",
    {
      method: "POST",
      body: payload,
      revalidate: false,
    },
    baseUrl
  );

  if (response.result === false) {
    throw new Error(formatAdvantShopErrors(response.errors));
  }

  const advantshopOrderNumber = response.obj?.Number?.trim();
  if (!advantshopOrderNumber) {
    throw new Error("AdvantShop не вернул номер заказа");
  }

  return {
    advantshopOrderId: response.obj?.Id,
    advantshopOrderNumber,
  };
}
