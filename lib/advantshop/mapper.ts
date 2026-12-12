import type { Product, ProductDetails, ProductTag } from "@/lib/data";
import { getCollectionName } from "@/lib/data";
import type { CollectionSlug } from "@/lib/products";
import { getProductSlug } from "@/lib/product-slug";
import { inferProductTags, inferTagsFromCollection, parseTagsFromPropertyValue } from "@/lib/products";
import { hasRecommendedProperty } from "@/lib/recommended";
import { resolveAdvantShopImageUrl, resolveAdvantShopImageUrls } from "./images";
import { getAdvantShopProductAmount } from "./stock";
import type {
  AdvantShopCatalogProduct,
  AdvantShopPhoto,
  AdvantShopProductDetails,
  AdvantShopProperty,
} from "./types";

function pickCatalogImage(
  product: Pick<
    AdvantShopCatalogProduct,
    "photoBig" | "photoMiddle" | "photoSmall" | "photos"
  >
): string | undefined {
  const photos = product.photos ?? [];
  const main = photos.find((photo) => photo.main) ?? photos[0];

  return (
    main?.middleSrc ??
    product.photoMiddle ??
    main?.smallSrc ??
    product.photoSmall ??
    main?.bigSrc ??
    product.photoBig ??
    undefined
  );
}

function pickProductPageImage(
  product: Pick<
    AdvantShopCatalogProduct,
    "photoBig" | "photoMiddle" | "photoSmall" | "photos"
  >
): string | undefined {
  const photos = product.photos ?? [];
  const main = photos.find((photo) => photo.main) ?? photos[0];

  return (
    main?.bigSrc ??
    product.photoBig ??
    main?.middleSrc ??
    product.photoMiddle ??
    main?.smallSrc ??
    product.photoSmall ??
    undefined
  );
}

function collectProductPageImages(
  product: Pick<AdvantShopProductDetails, "photoBig" | "photoMiddle" | "photoSmall" | "photos">
): string[] {
  const fromPhotos = (product.photos ?? [])
    .map((photo) => photo.bigSrc ?? photo.middleSrc ?? photo.smallSrc)
    .filter((src): src is string => Boolean(src));

  if (fromPhotos.length) return fromPhotos;

  const single = pickProductPageImage(product);
  return single ? [single] : [];
}

function pickArtNo(
  item: Pick<AdvantShopCatalogProduct, "artNo" | "offers">
): string | undefined {
  return (
    item.artNo ??
    item.offers?.find((offer) => offer.isMain)?.artNo ??
    item.offers?.[0]?.artNo ??
    undefined
  );
}

function pickPrices(
  item: Pick<AdvantShopCatalogProduct, "price" | "priceWithDiscount" | "offers">
): { price: number; old?: number } {
  const mainOffer = item.offers?.find((offer) => offer.isMain) ?? item.offers?.[0];
  const basePrice = item.price ?? mainOffer?.price;
  const discountPrice =
    item.priceWithDiscount ??
    (mainOffer?.oldPrice != null &&
    mainOffer.oldPrice > (mainOffer.price ?? 0)
      ? mainOffer.price
      : undefined);

  if (basePrice == null || !Number.isFinite(basePrice)) {
    const offerPrice = mainOffer?.price;
    if (offerPrice != null && Number.isFinite(offerPrice)) {
      return { price: Math.round(offerPrice) };
    }
    return { price: 0 };
  }

  const price = Math.round(discountPrice ?? basePrice);
  const hasDiscount =
    discountPrice != null && Number.isFinite(basePrice) && basePrice > discountPrice;

  return {
    price,
    old: hasDiscount ? Math.round(basePrice) : undefined,
  };
}

function mapBadge(
  product: Pick<AdvantShopCatalogProduct, "newProduct" | "bestseller" | "sales">
): Product["tag"] {
  if (product.newProduct) return "new";
  if (product.bestseller || product.sales) return "hit";
  return undefined;
}

/**
 * Признак «Рекомендуем» для полки на главной.
 *
 * Источник — свойство товара «Рекомендованный» = «да», а не маркер.
 * Свойства приходят только при отдельном запросе `GET /api/products/{id}/properties`,
 * поэтому здесь мы просто читаем уже загруженные свойства товара.
 */
function isRecommendedProduct(properties: AdvantShopProperty[]): boolean {
  return hasRecommendedProperty(properties);
}

function resolveProductTags(
  item: AdvantShopCatalogProduct,
  properties: AdvantShopProperty[] = [],
  collectionSlug?: CollectionSlug
): ProductTag[] {
  const fromCollection = collectionSlug
    ? inferTagsFromCollection(collectionSlug)
    : [];
  const fromProperties = new Set<ProductTag>(fromCollection);

  for (const property of properties) {
    const name = (property.propertyName ?? property.name ?? "").toLowerCase();
    const value = property.propertyValue ?? property.value ?? "";

    if (name.includes("тег") || name.includes("метк")) {
      for (const tag of parseTagsFromPropertyValue(value)) {
        fromProperties.add(tag);
      }
    }
  }

  if (fromProperties.size) {
    return [...fromProperties];
  }

  return inferProductTags(item.name, item.briefDescription);
}

export function mapCatalogProduct(
  item: AdvantShopCatalogProduct,
  collectionSlug: CollectionSlug,
  properties: AdvantShopProperty[] = []
): Product {
  const { price, old } = pickPrices(item);
  const rawImage = pickCatalogImage(item);
  const tracksStock = collectionSlug === "pirotekhnika";
  const artNo = (tracksStock ? item.offerArtNo?.trim() : undefined) || pickArtNo(item)?.trim();

  return {
    id: item.productId,
    name: item.name,
    collectionSlug,
    collection: getCollectionName(collectionSlug),
    tags: resolveProductTags(item, properties, collectionSlug),
    price,
    old,
    colors: ["pink"],
    tag: mapBadge(item),
    recommended: isRecommendedProduct(properties),
    img: rawImage ? resolveAdvantShopImageUrl(rawImage, "middle") : undefined,
    artNo,
    stockLimit: tracksStock ? getAdvantShopProductAmount(item, artNo) ?? 0 : undefined,
    urlPath: item.urlPath,
  };
}

export function mapProductDetails(
  item: AdvantShopProductDetails,
  collectionSlug: CollectionSlug,
  properties: AdvantShopProperty[] = [],
  artNo?: string
): ProductDetails {
  const base = mapCatalogProduct({ ...item, offerArtNo: artNo }, collectionSlug, properties);
  const images = resolveAdvantShopImageUrls(collectProductPageImages(item), "big");
  const primaryImage = images[0] ?? base.img;

  return {
    ...base,
    img: primaryImage,
    slug: getProductSlug({ ...base, urlPath: item.urlPath }),
    description: item.description?.trim() || item.briefDescription?.trim(),
    briefDescription: item.briefDescription?.trim(),
    images: images.length ? images : primaryImage ? [primaryImage] : [],
  };
}
