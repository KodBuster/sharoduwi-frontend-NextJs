import type { Product } from "@/lib/data";

export function canIncreaseCartQuantity(product: Product | undefined, quantity: number): boolean {
  return product?.collectionSlug !== "pirotekhnika" || quantity < (product.stockLimit ?? 0);
}

export type CartItem = {
  id: number;
  name: string;
  image?: string;
  price: number;
  quantity: number;
  artNo?: string;
  urlPath?: string;
  collectionSlug?: Product["collectionSlug"];
};
