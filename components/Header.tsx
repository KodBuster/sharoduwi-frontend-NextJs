"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useApp } from "@/context/AppContext";
import { useCity } from "@/context/CityContext";
import { CitySwitcher } from "@/components/CitySwitcher";
import { CityLink } from "@/components/CityLink";
import { HowToOrderLink } from "@/components/HowToOrderLink";
import { HeaderSearchModal } from "@/components/HeaderSearchModal";
import { rememberCityPickerReturnPath } from "@/lib/cities";

const LOGO = ["Ш", "А", "Р", "О", "Д", "У", "В", "Ы"];

function buildSearchPageUrl(searchPath: string, query: string): string {
  const trimmed = query.trim();
  if (!trimmed) return searchPath;
  return `${searchPath}?q=${encodeURIComponent(trimmed)}`;
}

function focusHeaderSearchInput() {
  const input = document.getElementById("headSearchInput") as HTMLInputElement | null;
  if (!input) return;
  input.focus();
  const end = input.value.length;
  input.setSelectionRange(end, end);
}

export function Header() {
  const {
    cartCount,
    favCount,
    favOnly,
    searchQuery,
    setFavOnly,
    setSearchQuery,
    openCart,
    openMob,
    setActiveTag,
    setActiveCollection,
  } = useApp();
  const { href, isHome } = useCity();

  const pathname = usePathname();
  const router = useRouter();
  const searchRef = useRef<HTMLFormElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [resultsOpen, setResultsOpen] = useState(false);

  const catalogPath = href("/catalog");
  const searchPath = href("/search");
  const isCatalogPage = pathname === catalogPath;
  const isSearchPage =
    pathname === searchPath || pathname.endsWith("/search");

  const closeSearchUi = useCallback(() => {
    setSearchOpen(false);
    setResultsOpen(false);
  }, []);

  useEffect(() => {
    if (searchOpen) {
      focusHeaderSearchInput();
    }
  }, [searchOpen]);

  const scrollToShop = useCallback(() => {
    document
      .getElementById("shop")
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  const readSearchInputValue = useCallback(() => {
    const input = document.getElementById(
      "headSearchInput"
    ) as HTMLInputElement | null;
    return input?.value ?? searchQuery;
  }, [searchQuery]);

  const goToSearchResults = useCallback(
    (query?: string) => {
      const trimmed = (query ?? readSearchInputValue()).trim();
      if (!trimmed) {
        closeSearchUi();
        if (isSearchPage) {
          router.replace(searchPath, { scroll: false });
        }
        return;
      }

      setSearchQuery(trimmed);
      setResultsOpen(false);
      setSearchOpen(false);

      const nextUrl = buildSearchPageUrl(searchPath, trimmed);
      // push надёжнее обновляет useSearchParams при смене только ?q=
      router.push(nextUrl, { scroll: false });
    },
    [
      closeSearchUi,
      isSearchPage,
      readSearchInputValue,
      router,
      searchPath,
      setSearchQuery,
    ]
  );

  const handleSearchInput = useCallback(
    (value: string) => {
      setSearchQuery(value);
      const trimmed = value.trim();
      setResultsOpen(Boolean(trimmed));
      if (!searchOpen) setSearchOpen(true);
    },
    [searchOpen, setSearchQuery]
  );

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      const box = searchRef.current;
      const modal = (e.target as Element | null)?.closest?.(
        ".head-search-modal, .head-search-modal-overlay"
      );
      const target = e.target as Node;
      if (!searchOpen && !resultsOpen) return;
      if (box?.contains(target) || modal) return;
      closeSearchUi();
    };

    document.addEventListener("click", onDocClick);
    return () => document.removeEventListener("click", onDocClick);
  }, [closeSearchUi, resultsOpen, searchOpen]);

  const clearSearchQuery = useCallback(() => {
    setSearchQuery("");
    setResultsOpen(false);
    setSearchOpen(true);
    requestAnimationFrame(() => focusHeaderSearchInput());
  }, [setSearchQuery]);

  const onFavClick = () => {
    const next = !favOnly;
    if (next) {
      setActiveTag("Все");
      setActiveCollection(null);
      if (!isCatalogPage) {
        router.push(`${catalogPath}?fav=1#shop`);
        return;
      }
    } else if (isCatalogPage) {
      router.replace(catalogPath, { scroll: false });
    }
    setFavOnly(next);
    scrollToShop();
  };

  return (
    <header
      className={[
        "header",
        searchOpen || resultsOpen ? "header--search-open" : "",
        isHome ? "header--home" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      id="header"
    >
      <div className="header-inner">
        <CityLink href="/" className="logo" aria-label="ШАРОДУВЫ">
          {LOGO.map((l) => (
            <span key={l}>{l}</span>
          ))}
        </CityLink>
        <nav className="nav">
          <CityLink href="/catalog">Каталог</CityLink>
          <CityLink href="/delivery">Доставка</CityLink>
          <HowToOrderLink>Как заказать</HowToOrderLink>
          <a href={isHome ? "#contacts" : `${href("/")}#contacts`}>Контакты</a>
        </nav>
        <div className="header-city">
          <CitySwitcher compact inHeader />
        </div>
        <div className="head-actions">
          <a className="head-phone" href="tel:+79267086374" aria-label="Позвонить">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M22 16.9v3a2 2 0 01-2.2 2 19.8 19.8 0 01-8.6-3 19.5 19.5 0 01-6-6 19.8 19.8 0 01-3-8.6A2 2 0 014.1 2h3a2 2 0 012 1.7c.1.9.3 1.8.6 2.6a2 2 0 01-.5 2.1L8.1 9.9a16 16 0 006 6l1.5-1.1a2 2 0 012.1-.5c.8.3 1.7.5 2.6.6a2 2 0 011.7 2z" />
            </svg>
            <span>+7 926 708-63-74</span>
          </a>
          <form
            className={`head-search${searchOpen ? " open" : ""}`}
            id="headSearch"
            ref={searchRef}
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              goToSearchResults(readSearchInputValue());
            }}
          >
            <button
              className="hs-btn"
              id="hsBtn"
              aria-label={searchQuery.trim() ? "Перейти к результатам поиска" : "Поиск по каталогу"}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (searchOpen) {
                  if (searchQuery.trim() || readSearchInputValue().trim()) {
                    goToSearchResults();
                  } else {
                    closeSearchUi();
                  }
                } else {
                  setSearchOpen(true);
                }
              }}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="11" cy="11" r="7" />
                <path d="M21 21l-4.3-4.3" />
              </svg>
            </button>
            <input
              type="search"
              name="q"
              id="headSearchInput"
              placeholder="Название или артикул…"
              aria-label="Поиск по каталогу"
              autoComplete="off"
              enterKeyHint="search"
              value={searchQuery}
              onFocus={() => {
                setSearchOpen(true);
                if (searchQuery.trim()) setResultsOpen(true);
              }}
              onChange={(e) => handleSearchInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  if (resultsOpen) {
                    setResultsOpen(false);
                    return;
                  }
                  setSearchQuery("");
                  closeSearchUi();
                }
              }}
            />
            {searchQuery.length > 0 && (
              <button
                type="button"
                className="hs-clear"
                aria-label="Очистить поиск"
                onMouseDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                }}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  clearSearchQuery();
                }}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                  <path d="M18 6L6 18M6 6l12 12" />
                </svg>
              </button>
            )}
          </form>
          <button
            className={`icon-btn fav-btn${favOnly ? " active" : ""}`}
            id="favBtn"
            aria-label="Избранное"
            type="button"
            onClick={onFavClick}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M20.8 5.2a5.5 5.5 0 00-7.8 0L12 6.2l-1-1a5.5 5.5 0 00-7.8 7.8L12 22l8.8-9a5.5 5.5 0 000-7.8z" />
            </svg>
            <span className={`cart-count fav-count${favCount > 0 ? " show" : ""}`} id="favCount">
              {favCount}
            </span>
          </button>
          <Link
            href="/cities"
            className="icon-btn head-delivery-location"
            aria-label="Место доставки"
            onClick={() => rememberCityPickerReturnPath(pathname)}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 10c0 6-9 11-9 11s-9-5-9-11a9 9 0 0118 0z" />
              <circle cx="12" cy="10" r="3" />
            </svg>
          </Link>
          <button className="icon-btn hdr-burger" id="hdrBurger" aria-label="Меню" type="button" onClick={openMob}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
              <path d="M4 7h16M4 12h16M4 17h16" />
            </svg>
          </button>
          <button className="icon-btn" id="openCart" aria-label="Корзина" type="button" onClick={openCart}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="9" cy="20" r="1.6" />
              <circle cx="18" cy="20" r="1.6" />
              <path d="M1.5 2.5h3l2.3 12.1a1.7 1.7 0 001.7 1.4h8.4a1.7 1.7 0 001.7-1.3L22 7H6" />
            </svg>
            <span className={`cart-count${cartCount > 0 ? " show" : ""}`} id="cartCount">
              {cartCount}
            </span>
          </button>
        </div>
      </div>
      <HeaderSearchModal
        query={searchQuery}
        open={resultsOpen}
        anchorRef={searchRef}
        onClose={() => setResultsOpen(false)}
        onGoToResults={goToSearchResults}
        onSelectProduct={closeSearchUi}
      />
    </header>
  );
}
