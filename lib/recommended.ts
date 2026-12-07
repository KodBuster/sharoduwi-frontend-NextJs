import type { Product } from "@/lib/data";

/** Больше 8 не нужно: десктоп показывает 4×2, остальное скрывает CSS */
export const RECOMMENDED_LIMIT = 8;

/** Название свойства в AdvantShop, которым помечают товары для полки «Рекомендуем» */
export const RECOMMENDED_PROPERTY_NAME = "Рекомендованный";

/**
 * Основа названия свойства. Сравниваем по ней, а не по полному слову,
 * чтобы не зависеть от формы в админке: «Рекомендованный», «Рекомендованная»,
 * «Рекомендованные товары» — всё это одна и та же метка.
 */
const RECOMMENDED_PROPERTY_STEM = "рекомендован";

/** Значения, которые в админке означают «да» */
const TRUTHY_PROPERTY_VALUES = new Set([
  "да",
  "yes",
  "true",
  "1",
  "+",
  "есть",
  "y",
]);

/** Нормализация: регистр, ё→е, кавычки и лишние пробелы */
function normalizePropertyText(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[«»"'`]/g, "")
    .replace(/\s+/g, " ");
}

/**
 * Свойство «Рекомендованный» со значением «да».
 *
 * В AdvantShop булевы свойства можно завести и как список («Да»/«Нет»),
 * и как галочку — поэтому кроме «да» принимаем типовые варианты истины.
 * Пустое значение и «нет» рекомендацией не считаются.
 */
export function isRecommendedProperty(
  name: string | undefined,
  value: string | undefined
): boolean {
  if (!name || !value) return false;

  const normalizedName = normalizePropertyText(name);
  if (!normalizedName.includes(RECOMMENDED_PROPERTY_STEM)) {
    return false;
  }

  // В списке значений может прийти «Да, Нет» — рекомендацией считаем только чистое «да»
  const normalizedValue = normalizePropertyText(value);
  if (!normalizedValue) return false;

  return normalizedValue
    .split(/[,;]/)
    .some((part) => TRUTHY_PROPERTY_VALUES.has(part.trim()));
}

/** Есть ли среди свойств товара «Рекомендованный = да» */
export function hasRecommendedProperty(
  properties: { name?: string; value?: string; propertyName?: string; propertyValue?: string }[]
): boolean {
  return properties.some((property) =>
    isRecommendedProperty(
      property.propertyName ?? property.name,
      property.propertyValue ?? property.value
    )
  );
}

/**
 * Список для полки «Рекомендуем».
 *
 * Товары приходят с сервера: свойство «Рекомендованный» есть только в ответе
 * `GET /api/products/{id}/properties`, а в общий каталог AdvantShop его не отдаёт.
 * Поэтому клиент не может собрать полку сам и лишь ограничивает длину.
 */
export function resolveRecommendedProducts(
  serverItems?: Product[]
): Product[] {
  return (serverItems ?? []).slice(0, RECOMMENDED_LIMIT);
}
