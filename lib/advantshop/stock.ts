import type { AdvantShopCatalogProduct } from "./types";

type StockSource = Pick<AdvantShopCatalogProduct, "offers" | "amount" | "amountOffer" | "offerArtNo" | "offerId">;

/** Остаток того предложения, артикул которого отправляется в заказ. */
export function getAdvantShopProductAmount(item: StockSource, artNo?: string): number | undefined {
  const offers = item.offers ?? [];
  const offer = artNo
    ? offers.find((entry) => entry.artNo?.trim() === artNo)
    : offers.find((entry) => entry.offerId === item.offerId) ??
      offers.find((entry) => entry.isMain) ?? offers[0];
  const catalogOfferMatches =
    !artNo || !item.offerArtNo || item.offerArtNo.trim() === artNo;
  const amount =
    offer?.amount ??
    (catalogOfferMatches ? item.amountOffer : undefined) ??
    (offers.length <= 1 && (offers.length === 0 || offer) ? item.amount : undefined);
  return typeof amount === "number" && Number.isFinite(amount)
    ? Math.max(0, Math.floor(amount))
    : undefined;
}
