import { NextResponse } from "next/server";

import {
  buildGlobalSitemapEntries,
  buildProductSitemapEntries,
  buildRegionalSitemapEntries,
} from "@/lib/sitemap/entries";

/**
 * Карта сайта отдаётся route handler'ом, а не `app/sitemap.ts`, чтобы она
 * гарантированно строилась в рантайме.
 *
 * Причина: в Docker-образ Amvera переменные окружения (ADVANTSHOP_*) задаются
 * в панели и недоступны на этапе `next build`, поэтому сгенерированная при
 * сборке карта содержала демо-товары. Рантайм-генерация берёт живой каталог
 * и подхватывает новые товары без редеплоя.
 */
export const dynamic = "force-dynamic";
export const revalidate = 0;

type SitemapEntry = {
  url: string;
  lastModified?: string | Date;
  changeFrequency?: string;
  priority?: number;
};

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function serializeSitemap(entries: SitemapEntry[]): string {
  const urls = entries.map((entry) => {
    const parts = [`    <loc>${escapeXml(entry.url)}</loc>`];

    if (entry.lastModified) {
      const date =
        entry.lastModified instanceof Date
          ? entry.lastModified
          : new Date(entry.lastModified);
      if (!Number.isNaN(date.getTime())) {
        parts.push(`    <lastmod>${date.toISOString()}</lastmod>`);
      }
    }
    if (entry.changeFrequency) {
      parts.push(`    <changefreq>${entry.changeFrequency}</changefreq>`);
    }
    if (typeof entry.priority === "number") {
      parts.push(`    <priority>${entry.priority.toFixed(1)}</priority>`);
    }

    return `  <url>\n${parts.join("\n")}\n  </url>`;
  });

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls,
    "</urlset>",
    "",
  ].join("\n");
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const sitemapId = id.replace(/\.xml$/, "");

  const now = new Date();
  let entries: SitemapEntry[] = [];

  if (sitemapId === "global") {
    entries = await buildGlobalSitemapEntries(now);
  } else if (sitemapId === "regions") {
    entries = buildRegionalSitemapEntries(now);
  } else if (sitemapId.startsWith("products-")) {
    const batchIndex = Number(sitemapId.slice("products-".length));
    if (Number.isFinite(batchIndex)) {
      entries = await buildProductSitemapEntries(batchIndex, now);
    }
  } else {
    return NextResponse.json({ error: "Unknown sitemap id" }, { status: 404 });
  }

  return new NextResponse(serializeSitemap(entries), {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control":
        "public, max-age=0, s-maxage=3600, stale-while-revalidate=86400",
    },
  });
}
