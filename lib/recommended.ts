import type { Product } from "@/lib/data";

/** Больше 8 не нужно: десктоп показывает 4×2, остальное скрывает CSS */
export const RECOMMENDED_LIMIT = 8;

/**
 * Список для полки «Рекомендуем».
 * Приоритет — серверный список (рендерится сразу, без мигания),
 * иначе берём товары с меткой «Рекомендуем» из загруженного каталога.
 */
export function resolveRecommendedProducts(
  catalog: Product[],
  serverItems?: Product[]
): Product[] {
  const list = serverItems?.length
    ? serverItems
    : catalog.filter((product) => product.recommended);

  return list.slice(0, RECOMMENDED_LIMIT);
}
