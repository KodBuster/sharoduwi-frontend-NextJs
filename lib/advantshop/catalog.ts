import type { CollectionSlug } from "@/lib/products";
import type { Product, ProductDetails } from "@/lib/data";
import { COLLECTIONS, COLLECTION_REQUIRE_POSITIVE_STOCK } from "@/lib/data";
import { advantshopClientFetch, advantshopFetch } from "./client";
import { getCollectionCategoryPaths } from "./config";
import { mapCatalogProduct, mapProductDetails } from "./mapper";
import { isAdvantShopProductInStock } from "./stock";
import {
  hasRecommendedProperty,
  isRecommendedPropertyName,
  isTruthyPropertyValue,
  RECOMMENDED_LIMIT,
} from "@/lib/recommended";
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

/** Сколько товаров параллельно опрашиваем на свойство (запрос лёгкий, GET) */
const RECOMMENDED_PROPERTY_CONCURRENCY = 12;

/**
 * Бюджет времени на сборку полки.
 *
 * Свойства AdvantShop отдаёт только по одному товару, поэтому первый проход
 * по каталогу небыстрый. Результат кэшируется на 5 минут, так что медленный
 * первый проход допустим — но страница не должна висеть бесконечно.
 * К этому моменту отдаём то, что успели найти, а не пустой список.
 */
const RECOMMENDED_SCAN_TIMEOUT_MS = 20_000;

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

/**
 * Свойства товара из карточки.
 *
 * Тип `inDetails` — то, что AdvantShop показывает в детальном описании и по
 * умолчанию отдаёт в API. Ошибку логируем: раньше она глушилась молча, и
 * «рекомендованный» товар мог выпасть из полки без единого следа в логах.
 */
async function fetchProductProperties(productId: number): Promise<AdvantShopProperty[]> {
  const response = await advantshopClientFetch<AdvantShopPropertiesResponse>(
    `/api/products/${productId}/properties`,
    { searchParams: { type: "inDetails" } }
  ).catch((error) => {
    console.warn(
      `AdvantShop: свойства товара ${productId} недоступны`,
      error
    );
    return [] as AdvantShopPropertiesResponse;
  });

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

type AdvantShopFilterFacetValue = {
  id?: string | number;
  text?: string;
};

type AdvantShopFilterFacet = {
  type?: string;
  title?: string;
  values?: AdvantShopFilterFacetValue[];
};

/**
 * Фасеты фильтра категории — единственное место, где API отдаёт id значений
 * свойства. Нужны, чтобы отфильтровать товары на стороне AdvantShop вместо
 * перебора свойств каждого товара (в каталоге их 650+, это сотни запросов).
 */
async function fetchCatalogFilterFacets(
  url: string
): Promise<AdvantShopFilterFacet[]> {
  try {
    const response = await advantshopClientFetch<
      AdvantShopFilterFacet[] | { status?: string }
    >("/api/catalog/filter", { method: "POST", body: { url } });

    return Array.isArray(response) ? response : [];
  } catch (error) {
    console.warn(`AdvantShop: фасеты фильтра недоступны для "${url}"`, error);
    return [];
  }
}

/** id значений свойства «Рекомендованный» = «да» в фасетах категории */
async function fetchRecommendedValueIds(
  url: string
): Promise<Array<string | number>> {
  const facets = await fetchCatalogFilterFacets(url);
  const ids = new Set<string | number>();

  for (const facet of facets) {
    if (facet.type !== "prop") continue;
    if (!isRecommendedPropertyName(facet.title)) continue;

    for (const value of facet.values ?? []) {
      if (value.id == null) continue;
      if (!isTruthyPropertyValue(value.text)) continue;
      const numeric = Number(value.id);
      ids.add(Number.isFinite(numeric) ? numeric : String(value.id));
    }
  }

  return [...ids];
}

/**
 * Оставить товары, у которых свойство «Рекомендованный» = «да».
 *
 * Свойства AdvantShop отдаёт только по одному товару
 * (`GET /api/products/{id}/properties`), в списке каталога их нет.
 * Проверяем параллельно, с ограничением, чтобы не уронить магазин.
 *
 * Проверяем ВЕСЬ переданный список, без обрезки по числу запросов и без
 * зависимости от порядка категорий. Раньше стоял бюджет 160 запросов с обрезкой
 * по категориям, из-за чего «Пиротехника» (последняя, 22-я в COLLECTIONS)
 * не проверялась никогда, и полка всегда оставалась пустой.
 */
async function keepRecommendedOnly(
  products: Product[],
  limit: number,
  deadline: number
): Promise<Product[]> {
  const found: { index: number; product: Product }[] = [];
  let nextIndex = 0;

  async function worker() {
    while (found.length < limit) {
      if (Date.now() > deadline) return;

      const index = nextIndex;
      nextIndex += 1;
      if (index >= products.length) return;

      const product = products[index];
      const properties = await fetchProductProperties(product.id);
      if (!hasRecommendedProperty(properties)) continue;
      if (found.length >= limit) return;

      found.push({ index, product: { ...product, recommended: true } });
    }
  }

  const workers = Array.from(
    { length: Math.min(RECOMMENDED_PROPERTY_CONCURRENCY, products.length) },
    () => worker()
  );
  await Promise.all(workers);

  // Порядок каталога стабильнее случайного порядка параллельных воркеров
  return found
    .sort((a, b) => a.index - b.index)
    .slice(0, limit)
    .map((entry) => entry.product);
}

/**
 * Быстрый путь: получить рекомендованные товары коллекции через фильтр каталога.
 *
 * Если свойство участвует в фильтре, каталог сам вернёт только нужные товары —
 * 2 запроса вместо перебора свойств. Кандидатов всё равно проверяем по свойствам:
 * магазин может проигнорировать `propertyLists`, и тогда вернётся вся категория —
 * без проверки мы бы пометили рекомендованными все товары подряд.
 */
async function collectRecommendedViaFilter(
  collectionSlug: CollectionSlug,
  limit: number,
  deadline: number
): Promise<Product[]> {
  const paths = getCollectionCategoryPaths(collectionSlug);
  if (!paths.length || limit <= 0) return [];

  const requireStock = COLLECTION_REQUIRE_POSITIVE_STOCK[collectionSlug];
  const picked = new Map<number, Product>();

  for (const url of paths) {
    if (picked.size >= limit || Date.now() > deadline) break;

    const valueIds = await fetchRecommendedValueIds(url);
    if (!valueIds.length) continue;

    try {
      const items = await fetchAllCatalogProducts({
        url,
        sorting: "NoSorting",
        propertyLists: [valueIds],
      });

      const candidates = items
        .filter((item) => !requireStock || isAdvantShopProductInStock(item))
        .map((item) => mapCatalogProduct(item, collectionSlug));

      if (!candidates.length) continue;

      const confirmed = await keepRecommendedOnly(
        candidates,
        limit - picked.size,
        deadline
      );

      for (const product of confirmed) {
        if (picked.size >= limit) break;
        picked.set(product.id, product);
      }
    } catch (error) {
      if (isMissingCategoryError(error)) continue;
      console.warn(
        `AdvantShop: фильтр рекомендаций не сработал для "${url}"`,
        error
      );
    }
  }

  return [...picked.values()];
}

/**
 * Товары со свойством «Рекомендованный» = «да» — для полки «Рекомендуем».
 *
 * Два пути, которые дополняют друг друга:
 *
 * 1. Фильтр каталога по id значения свойства — по коллекциям параллельно.
 *    Дёшево (~2 запроса на коллекцию). Работает только там, где свойство
 *    участвует в фильтре (иначе фасеты его не отдают).
 * 2. Проверка свойств товаров каталога. Дороже, но находит рекомендации везде,
 *    включая категории, у которых фасетов нет.
 *
 * Второй путь запускаем, если первый не набрал полку целиком: иначе товары из
 * категорий без фасетов терялись бы, стоило найтись хоть одному в другой.
 *
 * Результат кэшируется на 5 минут вместе с каталогом, `deadline` не даёт
 * странице висеть, если магазин тормозит.
 */
export async function fetchAdvantShopRecommendedProducts(options?: {
  limit?: number;
  timeoutMs?: number;
}): Promise<Product[]> {
  const limit = options?.limit ?? RECOMMENDED_LIMIT;
  const deadline =
    Date.now() + (options?.timeoutMs ?? RECOMMENDED_SCAN_TIMEOUT_MS);
  const found = new Map<number, Product>();

  await mapWithConcurrency(COLLECTIONS, 6, async (collection) => {
    if (found.size >= limit || Date.now() > deadline) return;

    const items = await collectRecommendedViaFilter(
      collection.slug,
      limit - found.size,
      deadline
    );

    for (const product of items) {
      if (found.size >= limit) break;
      if (!found.has(product.id)) found.set(product.id, product);
    }
  });

  // Полку не набрали — проверяем свойства всех товаров каталога
  if (found.size < limit && Date.now() < deadline) {
    const products = await fetchAdvantShopProducts().catch((error) => {
      console.warn("AdvantShop «Рекомендуем»: каталог недоступен", error);
      return [] as Product[];
    });

    const remaining = products.filter((product) => !found.has(product.id));
    const scanned = await keepRecommendedOnly(
      remaining,
      limit - found.size,
      deadline
    );

    for (const product of scanned) {
      if (found.size >= limit) break;
      found.set(product.id, product);
    }
  }

  if (!found.size) {
    console.warn(
      "AdvantShop «Рекомендуем»: товары со свойством «Рекомендованный» = «да» не найдены"
    );
  }

  return [...found.values()];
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
