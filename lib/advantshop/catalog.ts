import type { CollectionSlug } from "@/lib/products";
import type { Product, ProductDetails } from "@/lib/data";
import { COLLECTIONS, COLLECTION_REQUIRE_POSITIVE_STOCK } from "@/lib/data";
import { advantshopClientFetch, advantshopFetch } from "./client";
import { getCollectionCategoryPaths } from "./config";
import { mapCatalogProduct, mapProductDetails } from "./mapper";
import { isAdvantShopProductInStock } from "./stock";
import { hasRecommendedProperty, RECOMMENDED_LIMIT } from "@/lib/recommended";
import type {
  AdvantShopCatalogResponse,
  AdvantShopCategoriesResponse,
  AdvantShopProductDetails as AdvantShopProductDetailsResponse,
  AdvantShopProperty,
  AdvantShopPropertiesResponse,
} from "./types";

const SORT_MAP: Record<string, string> = {
  default: "NoSorting",
  "price-asc": "AscByPrice",
  "price-desc": "DescByPrice",
  new: "DescByAddingDate",
};

/** Сколько товаров параллельно проверяем на свойство «Рекомендованный» */
const RECOMMENDED_PROPERTY_CONCURRENCY = 4;

/**
 * Общий лимит проверок свойств за один обход.
 *
 * Свойства отдаются только по одному товару (`GET /api/products/{id}/properties`),
 * поэтому полный перебор каталога — это тысячи запросов и гарантированный таймаут.
 * Ограничиваем бюджет: проверяем понемногу в каждой категории, чтобы рекомендация
 * нашлась в любой из них, а не только в первой.
 */
const RECOMMENDED_TOTAL_CHECKS = 160;

/** Сколько товаров проверяем в одной категории за проход */
const RECOMMENDED_CHECKS_PER_CATEGORY = 12;

function isMissingCategoryError(error: unknown): boolean {
  return (
    error instanceof Error && error.message.includes("Категория не найдена")
  );
}

function flattenAdvantShopProperties(
  response: AdvantShopPropertiesResponse
): AdvantShopProperty[] {
  if (Array.isArray(response)) {
    return response.flatMap((group) => group.properties ?? []);
  }

  return response.properties ?? [];
}

async function fetchCatalogPage(body: Record<string, unknown>) {
  return advantshopClientFetch<AdvantShopCatalogResponse>("/api/catalog", {
    method: "POST",
    body,
  });
}

async function fetchAllCatalogProducts(body: Record<string, unknown>) {
  const products: NonNullable<AdvantShopCatalogResponse["products"]> = [];
  let page = 1;
  let totalPages = 1;
  const pageSize = 500;

  do {
    const response = await fetchCatalogPage({
      ...body,
      page,
      itemsPerPage: pageSize,
    });
    products.push(...(response.products ?? []));
    totalPages = response.pager?.totalPageCount ?? 1;
    page += 1;
  } while (page <= totalPages);

  return products;
}

async function fetchProductProperties(productId: number): Promise<AdvantShopProperty[]> {
  const response = await advantshopClientFetch<AdvantShopPropertiesResponse>(
    `/api/products/${productId}/properties`,
    { searchParams: { type: "inDetails" } }
  ).catch(() => [] as AdvantShopPropertiesResponse);

  return flattenAdvantShopProperties(response);
}

export async function fetchAdvantShopCategories() {
  return advantshopFetch<AdvantShopCategoriesResponse>("/api/categories", {
    searchParams: { parentCategoryId: 0, extended: true },
  });
}

async function mapCatalogItems(
  items: NonNullable<AdvantShopCatalogResponse["products"]>,
  collectionSlug: CollectionSlug
): Promise<Product[]> {
  // Без отдельного GET properties на каждый товар: иначе полный каталог
  // делает сотни запросов и регулярно укладывается в timeout AdvantShop.
  // Теги берутся из коллекции / названия; свойства подгружаются на карточке товара.
  return items.map((item) => mapCatalogProduct(item, collectionSlug));
}

/** Ограниченный параллелизм: полный каталог иначе валит shop.sharoduwi.ru. */
async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  mapper: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(items[index]);
    }
  }

  const workers = Array.from(
    { length: Math.min(concurrency, Math.max(items.length, 1)) },
    () => worker()
  );
  await Promise.all(workers);
  return results;
}

async function fetchProductsForCollection(
  collectionSlug: CollectionSlug,
  sort: string
): Promise<Product[]> {
  const paths = getCollectionCategoryPaths(collectionSlug);
  if (!paths.length) return [];

  const itemsById = new Map<
    number,
    NonNullable<AdvantShopCatalogResponse["products"]>[number]
  >();

  for (const url of paths) {
    try {
      const items = await fetchAllCatalogProducts({ url, sorting: sort });
      const requireStock = COLLECTION_REQUIRE_POSITIVE_STOCK[collectionSlug];
      for (const item of items) {
        if (requireStock && !isAdvantShopProductInStock(item)) continue;
        itemsById.set(item.productId, item);
      }
    } catch (error) {
      if (isMissingCategoryError(error)) {
        console.warn(
          `AdvantShop category not found for "${collectionSlug}" (url: ${url})`
        );
        continue;
      }
      throw error;
    }
  }

  if (!itemsById.size) return [];

  return mapCatalogItems(Array.from(itemsById.values()), collectionSlug);
}

/**
 * Проверить свойства товаров и отобрать те, у которых «Рекомендованный» = «да».
 *
 * Свойства в AdvantShop отдаются только отдельным запросом на каждый товар,
 * поэтому:
 *  • идём с ограниченным параллелизмом, чтобы не уронить магазин;
 *  • останавливаемся, когда набрали нужное количество;
 *  • уважаем бюджет времени — если не успели, отдаём то, что нашли.
 */
async function pickRecommendedProducts(
  items: NonNullable<AdvantShopCatalogResponse["products"]>,
  collectionSlug: CollectionSlug,
  limit: number,
  deadline: number
): Promise<Product[]> {
  const picked: Product[] = [];
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length && picked.length < limit) {
      if (Date.now() > deadline) return;

      const index = nextIndex;
      nextIndex += 1;
      const item = items[index];

      const properties = await fetchProductProperties(item.productId);
      if (!hasRecommendedProperty(properties)) continue;
      if (picked.length >= limit) return;
      if (Date.now() > deadline) return;

      picked.push(mapCatalogProduct(item, collectionSlug, properties));
    }
  }

  const workers = Array.from(
    { length: Math.min(RECOMMENDED_PROPERTY_CONCURRENCY, items.length) },
    () => worker()
  );
  await Promise.all(workers);

  return picked;
}

/**
 * Товары со свойством «Рекомендованный» = «да» — для полки на главной.
 *
 * Каталог AdvantShop не отдаёт свойства в общем списке (только по одному товару),
 * поэтому идём по категориям, проверяем свойства порциями и укладываемся в бюджет.
 * `deadline` защищает страницу от ожидания полного перебора каталога.
 */
export async function fetchAdvantShopRecommendedProducts(options?: {
  limit?: number;
  timeoutMs?: number;
}): Promise<Product[]> {
  const limit = options?.limit ?? RECOMMENDED_LIMIT;
  const deadline = Date.now() + (options?.timeoutMs ?? 7000);
  const picked = new Map<number, Product>();
  let checksLeft = RECOMMENDED_TOTAL_CHECKS;

  for (const collection of COLLECTIONS) {
    if (picked.size >= limit) break;
    if (Date.now() > deadline || checksLeft <= 0) break;

    const paths = getCollectionCategoryPaths(collection.slug);
    if (!paths.length) continue;

    const itemsById = new Map<
      number,
      NonNullable<AdvantShopCatalogResponse["products"]>[number]
    >();

    for (const url of paths) {
      if (Date.now() > deadline) break;
      try {
        const items = await fetchAllCatalogProducts({
          url,
          sorting: "NoSorting",
        });
        const requireStock = COLLECTION_REQUIRE_POSITIVE_STOCK[collection.slug];
        for (const item of items) {
          if (requireStock && !isAdvantShopProductInStock(item)) continue;
          itemsById.set(item.productId, item);
        }
      } catch (error) {
        if (isMissingCategoryError(error)) continue;
        console.warn(
          `AdvantShop recommended: категория недоступна для "${collection.slug}"`,
          error
        );
      }
    }

    if (!itemsById.size) continue;

    const batch = Array.from(itemsById.values()).slice(
      0,
      Math.min(RECOMMENDED_CHECKS_PER_CATEGORY, checksLeft)
    );

    const found = await pickRecommendedProducts(
      batch,
      collection.slug,
      limit - picked.size,
      deadline
    );
    checksLeft -= batch.length;

    for (const product of found) {
      if (picked.size >= limit) break;
      if (!picked.has(product.id)) picked.set(product.id, product);
    }
  }

  return Array.from(picked.values());
}

export async function fetchAdvantShopProducts(options?: {
  collection?: CollectionSlug;
  sort?: string;
}): Promise<Product[]> {
  const sort = SORT_MAP[options?.sort ?? "default"] ?? "NoSorting";

  if (options?.collection) {
    return fetchProductsForCollection(options.collection, sort);
  }

  const slugs = COLLECTIONS.map((collection) => collection.slug);
  if (!slugs.length) return [];

  const results = await mapWithConcurrency(slugs, 3, async (slug) => {
    try {
      return await fetchProductsForCollection(slug, sort);
    } catch (error) {
      console.warn(`AdvantShop collection unavailable for "${slug}":`, error);
      return [] as Product[];
    }
  });

  const merged = new Map<number, Product>();
  for (const list of results) {
    for (const product of list) {
      merged.set(product.id, product);
    }
  }

  return Array.from(merged.values());
}

export async function findAdvantShopProductById(
  productId: number
): Promise<Product | undefined> {
  const products = await fetchAdvantShopProducts();
  return products.find((product) => product.id === productId);
}

export async function loadAdvantShopProductDetails(
  productId: number,
  collectionSlug: CollectionSlug
): Promise<ProductDetails | null> {
  const [details, properties] = await Promise.all([
    advantshopClientFetch<AdvantShopProductDetailsResponse>(
      `/api/products/${productId}`
    ),
    fetchProductProperties(productId).catch(() => [] as AdvantShopProperty[]),
  ]);

  if (!details?.productId) return null;

  return mapProductDetails(details, collectionSlug, properties);
}
