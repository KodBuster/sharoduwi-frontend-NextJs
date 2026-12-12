import { unstable_cache } from "next/cache";

import {
  fetchAdvantShopProducts,
  fetchAdvantShopRecommendedProducts,
  loadAdvantShopProductDetails,
} from "@/lib/advantshop/catalog";
import {
  CATALOG_REVALIDATE_SECONDS,
  isAdvantShopConfigured,
} from "@/lib/advantshop/config";
import { PRODUCTS, type Product, type ProductDetails, type ProductTag } from "@/lib/data";
import { RECOMMENDED_LIMIT } from "@/lib/recommended";
import {
  buildStaticProductDetails,
  findProductBySlug,
} from "@/lib/product-slug";
import {
  productMatchesTag,
  resolveCollectionSlug,
  type CollectionSlug,
  type TagFilter,
} from "@/lib/products";

const getCachedAdvantShopCatalog = unstable_cache(
  async (collectionKey: string, sort: string) => {
    const collection =
      collectionKey === "all" ? undefined : (collectionKey as CollectionSlug);
    return fetchAdvantShopProducts({ collection, sort });
  },
  ["advantshop-catalog-v2"],
  { revalidate: CATALOG_REVALIDATE_SECONDS, tags: ["catalog"] }
);

function sortStaticProducts(products: Product[], sort: string): Product[] {
  const list = [...products];

  if (sort === "price-asc") {
    list.sort((a, b) => a.price - b.price);
  } else if (sort === "price-desc") {
    list.sort((a, b) => b.price - a.price);
  } else if (sort === "new") {
    list.sort((a, b) => Number(b.tag === "new") - Number(a.tag === "new"));
  }

  return list;
}

/**
 * Каталог для sitemap — только реальные товары AdvantShop.
 *
 * Демо-набор PRODUCTS сюда намеренно не подставляется: иначе в карту сайта
 * уходят URL, которых нет на витрине (сборка без env — типовой случай для Docker).
 * Если AdvantShop недоступен, лучше отдать пустой список, чем ложные URL.
 */
export async function getCatalogForSitemap(): Promise<Product[]> {
  if (!isAdvantShopConfigured()) {
    console.error(
      "Sitemap: AdvantShop не настроен (ADVANTSHOP_BASE_URL / ADVANTSHOP_CATEGORY_MAP) — товарные карты будут пустыми"
    );
    return [];
  }

  try {
    return await getCachedAdvantShopCatalog("all", "default");
  } catch (error) {
    console.error("Sitemap: каталог AdvantShop недоступен:", error);
    return [];
  }
}

export async function getCatalogProducts(options?: {
  collection?: CollectionSlug;
  sort?: string;
}): Promise<Product[]> {
  const sort = options?.sort ?? "default";

  if (isAdvantShopConfigured()) {
    try {
      return await getCachedAdvantShopCatalog(
        options?.collection ?? "all",
        sort
      );
    } catch (error) {
      console.error("AdvantShop catalog unavailable:", error);
    }
  }

  let products = [...PRODUCTS];

  if (options?.collection) {
    products = products.filter(
      (product) => product.collectionSlug === options.collection
    );
  }

  return sortStaticProducts(products, sort);
}

export function getCatalogSource(): "advantshop" | "static" {
  return isAdvantShopConfigured() ? "advantshop" : "static";
}

export function getProductById(
  products: Product[],
  id: number
): Product | undefined {
  return products.find((product) => product.id === id);
}

export function filterProductsByTag(
  products: Product[],
  tag: TagFilter
): Product[] {
  if (tag === "Все") return products;
  return products.filter((product) => productMatchesTag(product, tag));
}

export function filterProductsByCollection(
  products: Product[],
  collectionSlug: CollectionSlug | null
): Product[] {
  if (!collectionSlug) return products;
  return products.filter(
    (product) => product.collectionSlug === collectionSlug
  );
}

export async function getProductDetails(
  slug: string
): Promise<ProductDetails | null> {
  const products = await getCatalogProducts();
  const summary = findProductBySlug(products, slug);
  if (!summary) return null;

  if (isAdvantShopConfigured()) {
    try {
      const details = await loadAdvantShopProductDetails(
        summary.id,
        summary.collectionSlug,
        summary.artNo
      );
      if (details) {
        if (!Number.isFinite(details.price) || details.price <= 0) {
          details.price = summary.price;
          details.old = summary.old;
        }
        return details;
      }
    } catch (error) {
      console.error(`AdvantShop product details unavailable for ${slug}:`, error);
    }
  }

  return buildStaticProductDetails(summary);
}

export async function getRelatedProducts(
  product: Product,
  limit = 4
): Promise<Product[]> {
  const products = await getCatalogProducts({
    collection: product.collectionSlug,
  });

  return products.filter((item) => item.id !== product.id).slice(0, limit);
}

/**
 * Товары со свойством «Рекомендованный» = «да» — для полки «Рекомендуем» на главной.
 *
 * Каталог AdvantShop не отдаёт свойства товаров в общем списке, поэтому полка
 * собирается отдельным проходом с кэшем (5 мин, как каталог).
 * `timeoutMs` — страховка страницы: если магазин тормозит, отдаём пустой список,
 * а фоновый запрос всё равно прогреет кэш для следующего открытия.
 */
const getCachedRecommendedProducts = unstable_cache(
  async (limit: number) => {
    if (!isAdvantShopConfigured()) return [] as Product[];
    return fetchAdvantShopRecommendedProducts({ limit });
  },
  ["advantshop-recommended-v2"],
  { revalidate: CATALOG_REVALIDATE_SECONDS, tags: ["catalog"] }
);

export async function getRecommendedProducts(
  limit = RECOMMENDED_LIMIT,
  timeoutMs = 30_000
): Promise<Product[]> {
  const catalog = await Promise.race([
    getCachedRecommendedProducts(limit).catch((error) => {
      console.error("AdvantShop: не удалось собрать «Рекомендуем»:", error);
      return [] as Product[];
    }),
    new Promise<Product[]>((resolve) => {
      setTimeout(() => resolve([]), timeoutMs).unref?.();
    }),
  ]);

  return catalog.slice(0, limit);
}

export { resolveCollectionSlug };
