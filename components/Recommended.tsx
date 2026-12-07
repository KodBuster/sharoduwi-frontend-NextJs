"use client";

import { useMemo } from "react";

import { CityLink } from "@/components/CityLink";
import { ProductCard } from "@/components/product/ProductCard";
import { useApp } from "@/context/AppContext";
import type { Product } from "@/lib/data";
import { resolveRecommendedProducts } from "@/lib/recommended";

export function Recommended({ items }: { items?: Product[] }) {
  const { products } = useApp();

  const list = useMemo(
    () => resolveRecommendedProducts(products, items),
    [products, items]
  );

  // Нет товаров с меткой — полки нет, чтобы не показывать пустой блок
  if (!list.length) return null;

  return (
    <section className="sec rec-sec" id="recommended">
      <div className="wrap">
        <div className="sec-head reveal">
          <div className="sec-tag">
            <span className="dot" /> Подборка
          </div>
          <h2>Рекомендуем</h2>
          <p>
            Отобрали то, что чаще всего заказывают и хвалят — с этих композиций
            проще всего начать, если не хочется выбирать долго.
          </p>
        </div>
        <div className="products rec-products">
          {list.map((product, index) => (
            <ProductCard key={product.id} product={product} index={index} />
          ))}
        </div>
        <div className="more-wrap reveal">
          <CityLink href="/catalog" className="more-btn">
            <span>Весь каталог</span>
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M5 12h14M13 6l6 6-6 6" />
            </svg>
          </CityLink>
        </div>
      </div>
    </section>
  );
}
