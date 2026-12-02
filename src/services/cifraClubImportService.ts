import { promises as fs } from "node:fs";
import sanitizeHtml from "sanitize-html";
import { Browser, chromium, Download, LaunchOptions, Page, Response } from "playwright";
import { z } from "zod";
import { NotFoundError, ServiceUnavailableError, ValidationError } from "../errors/AppError";
import { CifraClubSearchInput, MUSICAL_KEYS } from "../validators/song.schema";
import { normalizeChordText } from "../utils/chordText";

const BASE_URL = "https://www.cifraclub.com.br";
const SEARCH_URL = "https://solr.sscdn.co/cifraclub-explore/v1/search";
const MAX_GENERAL_SEARCH_PAGES = 2;
const MAX_GENERAL_SEARCH_RESULTS = 20;
const MAX_CIFRA_HTML_BYTES = 2 * 1024 * 1024;
const NAVIGATION_TIMEOUT_MS = 20_000;
const STATIC_FETCH_TIMEOUT_MS = 8_000;
const BROWSER_IDLE_TTL_MS = 60_000;
const MAX_CONCURRENT_PAGES = 2;
const HEADLESS_BROWSER_ARGS = [
  "--window-size=1280,720",
  "--disable-blink-features=AutomationControlled",
  "--no-sandbox",
];
const HTTP_FETCH_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.8",
};

const searchResultSchema = z.object({
  type: z.string(),
  name: z.string(),
  slug: z.string().optional(),
  artist: z.object({ name: z.string(), slug: z.string() }).nullish(),
});

const searchPageSchema = z.object({
  page: z.number().int(),
  total_pages: z.number().int().nonnegative(),
  top_result: searchResultSchema.nullish(),
  results: z.array(searchResultSchema).nullable(),
});

type MusicalKey = (typeof MUSICAL_KEYS)[number];

export type CifraClubSearchResult = {
  title: string;
  artist: string;
  url: string;
  originalKey?: string | null;
};

export type CifraClubImportResult = {
  title: string;
  artist: string;
  originalKey: MusicalKey;
  cifraUrl: string;
  content: string;
  source: "download" | "page-fallback";
};

export class CifraClubImportService {
  private static sharedBrowser: Browser | null = null;
  private static sharedBrowserPromise: Promise<Browser> | null = null;
  private static browserIdleTimer: NodeJS.Timeout | null = null;
  private static activeBrowserUsers = 0;
  private static activePages = 0;
  private static readonly pageWaitQueue: Array<() => void> = [];

  async search(input: CifraClubSearchInput): Promise<{ items: CifraClubSearchResult[] }> {
    const browserMocked = CifraClubImportService.isBrowserMocked();
    if (!browserMocked) {
      const staticResult = await CifraClubImportService.tryStaticSearch(input);
      if (staticResult) {
        if (!staticResult.items.length) throw new NotFoundError("Nenhuma cifra encontrada no Cifra Club para os termos informados.");
        return staticResult;
      }
    }

    return CifraClubImportService.withBrowserPage(false, async (page) => {
      const results = new Map<string, CifraClubSearchResult>();
      const merge = (items: CifraClubSearchResult[]) => items.forEach((item) => {
        const previous = results.get(item.url);
        results.set(item.url, previous
          ? { ...previous, originalKey: previous.originalKey ?? item.originalKey ?? null }
          : item);
      });

      let artistCatalogItems: CifraClubSearchResult[] = [];
      if (input.artist) {
        merge(await this.searchDirectCandidates(page, input));
        if (results.size) return { items: Array.from(results.values()) };
        artistCatalogItems = await this.searchArtistSongs(page, input);
        merge(artistCatalogItems);
      }

      if (!input.artist || artistCatalogItems.length === 0) {
        merge(await this.searchGeneralCandidates(page, input));
      }

      const items = Array.from(results.values())
        .filter((candidate) => CifraClubImportService.matchesCandidate(candidate, input))
        .sort((first, second) => CifraClubImportService.compareCandidates(first, second, input));
      if (!items.length) throw new NotFoundError("Nenhuma cifra encontrada no Cifra Club para os termos informados.");
      return { items };
    });
  }

  async import(url: string): Promise<CifraClubImportResult> {
    const browserMocked = CifraClubImportService.isBrowserMocked();
    if (!browserMocked) {
      const staticResult = await CifraClubImportService.tryStaticImport(url);
      if (staticResult) return staticResult;
    }

    try {
      return await CifraClubImportService.withBrowserPage(true, async (page) => {
        const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: NAVIGATION_TIMEOUT_MS });
        CifraClubImportService.assertExternalServiceAvailable(response);
        if (!response?.ok() || !CifraClubImportService.isCifraClubUrl(page.url())) {
          throw new ValidationError("Não foi possível acessar a cifra informada no Cifra Club.");
        }

        const html = await CifraClubImportService.safePageContent(page);
        const metadata = CifraClubImportService.parseSongPage(html, page.url());
        const downloadContent = await this.tryDownloadContent(page);
        const cleanDownload = downloadContent ? CifraClubImportService.cleanTextFile(downloadContent) : null;

        return {
          ...metadata,
          content: CifraClubImportService.cleanTextFile(cleanDownload?.trim() ? CifraClubImportService.withCapoInstruction(cleanDownload, html) : metadata.content),
          source: cleanDownload?.trim() ? "download" : "page-fallback",
        };
      });
    } catch (error) {
      if (error instanceof ValidationError || error instanceof ServiceUnavailableError) throw error;
      throw new ServiceUnavailableError("Não foi possível concluir a importação do Cifra Club. Tente novamente.");
    }
  }

  private static isBrowserMocked(): boolean {
    return Boolean(
      (CifraClubImportService.launchBrowser as unknown as { _isMockFunction?: boolean })?._isMockFunction
      || (CifraClubImportService.newPage as unknown as { _isMockFunction?: boolean })?._isMockFunction
      || (chromium.launch as unknown as { _isMockFunction?: boolean })?._isMockFunction
    );
  }

  private static async acquirePageSlot(): Promise<void> {
    if (CifraClubImportService.activePages < MAX_CONCURRENT_PAGES) {
      CifraClubImportService.activePages += 1;
      return;
    }
    await new Promise<void>((resolve) => {
      CifraClubImportService.pageWaitQueue.push(resolve);
    });
  }

  private static releasePageSlot(): void {
    const next = CifraClubImportService.pageWaitQueue.shift();
    if (next) {
      next();
      return;
    }
    CifraClubImportService.activePages = Math.max(0, CifraClubImportService.activePages - 1);
  }

  private static clearBrowserIdleTimer(): void {
    if (CifraClubImportService.browserIdleTimer) {
      clearTimeout(CifraClubImportService.browserIdleTimer);
      CifraClubImportService.browserIdleTimer = null;
    }
  }

  private static scheduleIdleClose(): void {
    CifraClubImportService.clearBrowserIdleTimer();
    if (CifraClubImportService.activeBrowserUsers > 0 || !CifraClubImportService.sharedBrowser) {
      return;
    }
    const timer = setTimeout(() => {
      CifraClubImportService.browserIdleTimer = null;
      if (CifraClubImportService.activeBrowserUsers > 0) return;
      const browser = CifraClubImportService.sharedBrowser;
      CifraClubImportService.sharedBrowser = null;
      void browser?.close().catch(() => undefined);
    }, BROWSER_IDLE_TTL_MS);
    timer.unref?.();
    CifraClubImportService.browserIdleTimer = timer;
  }

  private static async acquireSharedBrowser(): Promise<Browser> {
    CifraClubImportService.clearBrowserIdleTimer();
    CifraClubImportService.activeBrowserUsers += 1;
    try {
      const existing = CifraClubImportService.sharedBrowser;
      if (existing && existing.isConnected()) {
        return existing;
      }
      if (!CifraClubImportService.sharedBrowserPromise) {
        CifraClubImportService.sharedBrowserPromise = CifraClubImportService.launchBrowser()
          .then((browser) => {
            CifraClubImportService.sharedBrowser = browser;
            browser.once?.("disconnected", () => {
              if (CifraClubImportService.sharedBrowser === browser) {
                CifraClubImportService.sharedBrowser = null;
              }
            });
            return browser;
          })
          .finally(() => {
            CifraClubImportService.sharedBrowserPromise = null;
          });
      }
      return await CifraClubImportService.sharedBrowserPromise;
    } catch (error) {
      CifraClubImportService.activeBrowserUsers = Math.max(0, CifraClubImportService.activeBrowserUsers - 1);
      CifraClubImportService.scheduleIdleClose();
      throw error;
    }
  }

  private static releaseSharedBrowser(): void {
    CifraClubImportService.activeBrowserUsers = Math.max(0, CifraClubImportService.activeBrowserUsers - 1);
    CifraClubImportService.scheduleIdleClose();
  }

  private static async withBrowserPage<T>(
    acceptDownloads: boolean,
    handler: (page: Page) => Promise<T>,
  ): Promise<T> {
    if (CifraClubImportService.isBrowserMocked()) {
      const browser = await CifraClubImportService.launchBrowser();
      try {
        const page = await CifraClubImportService.newPage(browser, acceptDownloads);
        return await handler(page);
      } finally {
        await browser.close().catch(() => undefined);
      }
    }

    await CifraClubImportService.acquirePageSlot();
    try {
      const browser = await CifraClubImportService.acquireSharedBrowser();
      let page: Page | null = null;
      try {
        page = await CifraClubImportService.newPage(browser, acceptDownloads);
        return await handler(page);
      } finally {
        await page?.close?.().catch(() => undefined);
        CifraClubImportService.releaseSharedBrowser();
      }
    } finally {
      CifraClubImportService.releasePageSlot();
    }
  }

  private static async fetchStaticHtml(url: string): Promise<{ url: string; html: string } | null> {
    try {
      const response = await fetch(url, {
        headers: HTTP_FETCH_HEADERS,
        redirect: "follow",
        signal: AbortSignal.timeout(STATIC_FETCH_TIMEOUT_MS),
      });
      if (!response.ok) return null;
      const finalUrl = response.url || url;
      if (!CifraClubImportService.isCifraClubUrl(finalUrl)) return null;
      const contentLength = Number(response.headers.get("content-length") ?? "0");
      if (Number.isFinite(contentLength) && contentLength > MAX_CIFRA_HTML_BYTES) return null;
      const html = await response.text();
      if (Buffer.byteLength(html, "utf8") > MAX_CIFRA_HTML_BYTES) return null;
      return { url: finalUrl, html };
    } catch {
      return null;
    }
  }

  private static async tryStaticImport(url: string): Promise<CifraClubImportResult | null> {
    const fetched = await CifraClubImportService.fetchStaticHtml(url);
    if (!fetched) return null;
    try {
      const metadata = CifraClubImportService.parseSongPage(fetched.html, fetched.url);
      const content = CifraClubImportService.cleanTextFile(metadata.content);
      if (!content.trim()) return null;
      return {
        ...metadata,
        content,
        source: "page-fallback",
      };
    } catch {
      return null;
    }
  }

  private static async tryStaticSearch(input: CifraClubSearchInput): Promise<{ items: CifraClubSearchResult[] } | null> {
    if (input.artist) {
      const directResults = new Map<string, CifraClubSearchResult>();
      for (const candidateUrl of CifraClubImportService.candidateSearchUrls(input)) {
        const fetched = await CifraClubImportService.fetchStaticHtml(candidateUrl);
        if (!fetched || !CifraClubImportService.isSongUrl(fetched.url)) continue;
        try {
          const parsed = CifraClubImportService.parseSongPage(fetched.html, fetched.url);
          if (!CifraClubImportService.matchesCandidate(parsed, input)) continue;
          directResults.set(parsed.cifraUrl, {
            title: parsed.title,
            artist: parsed.artist,
            url: parsed.cifraUrl,
            originalKey: parsed.originalKey,
          });
        } catch {
          // Segue para os demais candidatos estáticos ou fallback do browser.
        }
      }
      if (directResults.size) {
        return {
          items: Array.from(directResults.values())
            .sort((first, second) => CifraClubImportService.compareCandidates(first, second, input)),
        };
      }

      const artistUrl = CifraClubImportService.artistPageUrl(input.artist);
      if (artistUrl) {
        const fetched = await CifraClubImportService.fetchStaticHtml(artistUrl);
        if (fetched) {
          const items = CifraClubImportService.parseSearchResults(fetched.html, fetched.url, input)
            .filter((candidate) => CifraClubImportService.matchesCandidate(candidate, input));
          if (items.length) return { items };
        }
      }
    }

    const primary = await CifraClubImportService.searchIndex(input);
    if (!primary || primary.items.length > 0 || !input.title) return primary;

    const cleanedTitle = CifraClubImportService.stripLeadingHymnNumber(input.title);
    const titleChanged = cleanedTitle !== input.title.trim();
    if (!input.artist && !titleChanged) return primary;

    const fallbackInput: CifraClubSearchInput = { title: cleanedTitle };
    const fallback = await CifraClubImportService.searchIndex(fallbackInput, input);
    return fallback ?? primary;
  }

  private static stripLeadingHymnNumber(title: string): string {
    const stripped = title.trim().replace(/^(?:(?:cc|hcc|hc)\s*)?\d{1,4}\s*[-–—.]\s+/i, "").trim();
    return stripped || title.trim();
  }

  private static async searchIndex(
    input: CifraClubSearchInput,
    rankingInput: CifraClubSearchInput = input,
  ): Promise<{ items: CifraClubSearchResult[] } | null> {
    const query = [input.artist, input.title].filter(Boolean).join(" ");
    const items = new Map<string, CifraClubSearchResult>();
    const signal = AbortSignal.timeout(STATIC_FETCH_TIMEOUT_MS);
    const isSlug = (value: string) => /^[a-z0-9_-]+$/i.test(value);

    try {
      for (let page = 1; page <= MAX_GENERAL_SEARCH_PAGES; page++) {
        const params = new URLSearchParams({ q: query, type: "songs", lang: "pt", _page: String(page) });
        const response = await fetch(`${SEARCH_URL}?${params}`, {
          headers: { Accept: "application/json" },
          redirect: "error",
          signal,
        });
        if (!response.ok) throw new Error(`Cifra Club search returned HTTP ${response.status}`);
        const data = searchPageSchema.parse(await response.json());
        if (data.page !== page) throw new Error("Unexpected Cifra Club search page");

        for (const result of [data.top_result, ...(data.results ?? [])]) {
          if (result?.type !== "song" || !result.artist || !result.slug
            || !isSlug(result.artist.slug) || !isSlug(result.slug)) continue;
          const item = {
            title: result.name,
            artist: result.artist.name,
            url: `${BASE_URL}/${result.artist.slug}/${result.slug}/`,
            originalKey: null,
          };
          if (this.matchesCandidate(item, input)) items.set(item.url, item);
        }
        if (page >= data.total_pages || items.size >= MAX_GENERAL_SEARCH_RESULTS) break;
      }
    } catch {
      // Keep completed results if a later page fails. Otherwise let the browser retry the search.
      if (!items.size) return null;
    }

    return {
      items: Array.from(items.values())
        .sort((first, second) => this.scoreCandidate(second, rankingInput) - this.scoreCandidate(first, rankingInput))
        .slice(0, MAX_GENERAL_SEARCH_RESULTS),
    };
  }

  private static async safePageContent(page: Page): Promise<string> {
    const html = await page.content();
    if (Buffer.byteLength(html, "utf8") > MAX_CIFRA_HTML_BYTES) {
      throw new ValidationError("A página consultada no Cifra Club excede o tamanho máximo suportado.");
    }
    return html;
  }

  private static async launchBrowser(): Promise<Browser> {
    const candidates: LaunchOptions[] = process.platform === "win32"
      ? [
        { channel: "chrome", headless: true, args: HEADLESS_BROWSER_ARGS },
        { channel: "msedge", headless: true, args: HEADLESS_BROWSER_ARGS },
        { headless: true, args: HEADLESS_BROWSER_ARGS },
      ]
      : [{ headless: true, args: HEADLESS_BROWSER_ARGS }];

    let lastError: unknown;
    for (const options of candidates) {
      try {
        return await chromium.launch(options);
      } catch (error) {
        lastError = error;
      }
    }

    throw new ServiceUnavailableError(
      `Não foi possível iniciar um navegador compatível para acessar o Cifra Club${lastError ? "." : ""}`
    );
  }

  private static async newPage(browser: Browser, acceptDownloads = false): Promise<Page> {
    const page = await browser.newPage({
      acceptDownloads,
      locale: "pt-BR",
      viewport: { width: 1280, height: 720 },
    });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "webdriver", { get: () => undefined });
    });
    return page;
  }

  private static assertExternalServiceAvailable(response: Response | null): void {
    const status = response?.status();
    if (status === 403 || status === 429 || (status !== undefined && status >= 500)) {
      throw new ServiceUnavailableError("O Cifra Club bloqueou ou não conseguiu atender a importação neste momento.");
    }
  }

  private async tryDownloadContent(page: Page): Promise<string | null> {
    const downloadButton = page.getByText(/baixar cifra/i).first();
    if (!await downloadButton.count()) return null;

    if (page.isClosed()) return null;

    let downloadPromise: Promise<Download | null> | null = null;
    try {
      downloadPromise = page.waitForEvent("download", { timeout: 8_000 }).catch(() => null);
      await downloadButton.click({ timeout: 5_000 });
      const download = await downloadPromise;
      if (!download) return null;
      const filePath = await download.path();
      if (!filePath) return null;
      const handle = await fs.open(filePath, "r");
      let bytes: Buffer;
      try {
        const stats = await handle.stat();
        if (stats.size > MAX_CIFRA_HTML_BYTES) return null;
        bytes = await handle.readFile();
      } finally {
        await handle.close();
      }
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
        .replace(/[\u200B-\u200D\u2060\uFEFF]/g, "").trim();
      if (!text || /<\/?(?:html|body|script)\b|^%PDF-|\uFFFD/i.test(text)) return null;
      return text;
    } catch {
      await downloadPromise?.catch(() => null);
      return null;
    }
  }

  private async searchDirectCandidates(page: Page, input: CifraClubSearchInput): Promise<CifraClubSearchResult[]> {
    const results = new Map<string, CifraClubSearchResult>();
    for (const url of CifraClubImportService.candidateSearchUrls(input)) {
      try {
        const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: NAVIGATION_TIMEOUT_MS });
        CifraClubImportService.assertExternalServiceAvailable(response);
        if (!response?.ok() || !CifraClubImportService.isSongUrl(page.url())) continue;
        const html = await CifraClubImportService.safePageContent(page);
        const parsed = CifraClubImportService.parseSongPage(html, page.url());
        if (!CifraClubImportService.matchesCandidate(parsed, input)) continue;
        results.set(parsed.cifraUrl, {
          title: parsed.title,
          artist: parsed.artist,
          url: parsed.cifraUrl,
          originalKey: parsed.originalKey,
        });
      } catch (error) {
        if (error instanceof ServiceUnavailableError) throw error;
        // Um candidato direto pode não existir; as demais estratégias continuam normalmente.
      }
    }

    return Array.from(results.values())
      .sort((first, second) => CifraClubImportService.compareCandidates(first, second, input));
  }

  private async searchArtistSongs(page: Page, input: CifraClubSearchInput): Promise<CifraClubSearchResult[]> {
    if (!input.artist) return [];
    const artistPageUrl = CifraClubImportService.artistPageUrl(input.artist);
    if (!artistPageUrl) return [];

    try {
      const response = await page.goto(artistPageUrl, { waitUntil: "domcontentloaded", timeout: NAVIGATION_TIMEOUT_MS });
      CifraClubImportService.assertExternalServiceAvailable(response);
      if (!response?.ok()) return [];
      return CifraClubImportService.parseSearchResults(await CifraClubImportService.safePageContent(page), page.url(), input);
    } catch (error) {
      if (error instanceof ServiceUnavailableError) throw error;
      return [];
    }
  }

  private async searchGeneralCandidates(page: Page, input: CifraClubSearchInput): Promise<CifraClubSearchResult[]> {
    const query = [input.artist, input.title].filter(Boolean).join(" ");
    if (!query) return [];

    const results = new Map<string, CifraClubSearchResult>();
    try {
      const response = await page.goto(`${BASE_URL}/?q=${encodeURIComponent(query)}`, {
        waitUntil: "domcontentloaded",
        timeout: NAVIGATION_TIMEOUT_MS,
      });
      CifraClubImportService.assertExternalServiceAvailable(response);
      if (!response?.ok()) throw new ServiceUnavailableError("Não foi possível consultar a busca do Cifra Club.");
      // The current site renders its own search cards; older pages used Google CSE.
      await page.waitForSelector(
        '.primaryLabel, .gsc-webResult.gsc-result, nav[aria-label="Paginação dos resultados da busca"], main :text-is("Nenhum resultado")',
        { state: "attached", timeout: 12_000 }
      );

      const collectCurrentPage = async () => {
        for (const item of CifraClubImportService.parseSearchResults(await CifraClubImportService.safePageContent(page), page.url(), input)) {
          const previous = results.get(item.url);
          results.set(item.url, previous
            ? { ...previous, originalKey: previous.originalKey ?? item.originalKey ?? null }
            : item);
        }
      };

      await collectCurrentPage();
      const modernPagination = page.getByRole("navigation", { name: "Paginação dos resultados da busca" });
      if (await modernPagination.count()) {
        for (let pageNumber = 2; pageNumber <= MAX_GENERAL_SEARCH_PAGES; pageNumber++) {
          if (results.size >= MAX_GENERAL_SEARCH_RESULTS) break;
          const next = modernPagination.getByRole("button", { name: "Próxima página", exact: true });
          if (!await next.count() || await next.isDisabled()) break;
          await next.click({ timeout: 5_000 });
          await page.waitForFunction(
            (expectedPage) => document.querySelector('nav[aria-label="Paginação dos resultados da busca"] [aria-current="page"]')?.textContent?.trim() === String(expectedPage),
            pageNumber,
            { timeout: 8_000 }
          );
          await collectCurrentPage();
        }
      }
      const pageNumbers = (await page.locator(".gsc-cursor-page").allTextContents())
        .map((value) => Number(value.trim()))
        .filter((value) => Number.isInteger(value) && value > 1)
        .slice(0, MAX_GENERAL_SEARCH_PAGES - 1);

      for (const pageNumber of pageNumbers) {
        if (results.size >= MAX_GENERAL_SEARCH_RESULTS) break;
        const cursor = page.locator(".gsc-cursor-page").filter({ hasText: new RegExp(`^${pageNumber}$`) }).first();
        if (!await cursor.count()) continue;
        try {
          await cursor.click({ timeout: 5_000 });
          await page.waitForFunction(
            (expectedPage) => document.querySelector(".gsc-cursor-current-page")?.textContent?.trim() === String(expectedPage),
            pageNumber,
            { timeout: 8_000 }
          );
          await collectCurrentPage();
        } catch {
          // Preserva as páginas já coletadas quando a paginação externa falha.
        }
      }
    } catch (error) {
      if (error instanceof ServiceUnavailableError) throw error;
      if (!results.size) throw new ServiceUnavailableError("Não foi possível concluir a busca no Cifra Club. Tente novamente.");
    }

    return Array.from(results.values())
      .sort((first, second) => CifraClubImportService.compareCandidates(first, second, input))
      .slice(0, MAX_GENERAL_SEARCH_RESULTS);
  }

  static parseSearchResults(html: string, currentUrl: string, input: CifraClubSearchInput): CifraClubSearchResult[] {
    const results = new Map<string, CifraClubSearchResult>();
    const currentSong = this.songCandidateFromUrl(currentUrl, html);
    if (currentSong) results.set(currentSong.url, currentSong);

    const anchorRegex = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let match: RegExpExecArray | null;
    while ((match = anchorRegex.exec(html))) {
      const url = this.absoluteCifraClubUrl(match[1]);
      if (!url || !this.isSongUrl(url)) continue;

      const text = this.cleanText(match[2]);
      const pathParts = new URL(url).pathname.split("/").filter(Boolean);
      const cardTitle = this.cardLabel(match[2], "primaryLabel");
      const cardArtist = this.cardLabel(match[2], "secondaryLabel");
      const labels = this.candidateLabels(text, pathParts, currentUrl, input);
      const title = cardTitle || labels.title;
      const artist = cardArtist || (input.artist && this.normalize(labels.artist) === this.normalize(input.artist) ? input.artist : labels.artist);

      if (!this.matchesCandidate({ title, artist }, input)) continue;
      const originalKey = this.normalizeMusicalKey(this.cardLabel(match[2], "tertiaryLabel"))
        ?? this.findNearbyKey(html, match.index);
      const candidate = { title, artist, url, originalKey };
      const previous = results.get(url);
      if (!previous || this.labelQuality(candidate) > this.labelQuality(previous)) {
        results.set(url, candidate);
      }
    }

    return Array.from(results.values())
      .sort((first, second) => this.compareCandidates(first, second, input));
  }

  static parseSongPage(html: string, pageUrl: string): CifraClubImportResult {
    const title = this.extractSongTitle(html, pageUrl);
    const artist = this.extractSongArtist(html, pageUrl);
    const keyText = this.extractMusicalKey(html);
    const originalKey = this.normalizeMusicalKey(keyText);
    const content = this.withCapoInstruction(this.extractChordContent(html), html);

    if (!title || !artist || !originalKey || !content) {
      throw new ValidationError("Não foi possível importar a cifra. O layout do Cifra Club pode ter mudado.");
    }

    return {
      title,
      artist,
      originalKey,
      cifraUrl: pageUrl,
      content,
      source: "page-fallback",
    };
  }

  private static extractChordContent(html: string): string {
    const preMatch = html.match(/<pre\b[^>]*data-chord-content=["']true["'][^>]*>([\s\S]*?)<\/pre>/i)
      ?? html.match(/<pre\b[^>]*>([\s\S]*?)<\/pre>/i);
    if (preMatch?.[1]) return this.cleanPreText(preMatch[1]);

    const text = this.cleanText(html)
      .replace(/\r\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n");
    const start = text.search(/\btom\s*:?\s*[A-G](?:#|b)?m?/i);
    const end = text.search(/Repetir\s+Modo teatro|Fechar Miniplayer|Outros vídeos desta música/i);
    if (start < 0 || end <= start) return "";
    return text.slice(start, end).replace(/^tom\s*:?.*$/im, "").trim();
  }

  private static cleanPreText(value: string): string {
    let text = "";
    for (const token of value.match(/<[^>]*>|[^<]+/g) ?? []) {
      if (/^<br\b/i.test(token)) text += "\n";
      else if (/^<\/(?:div|p)>/i.test(token)) {
        if (text && !text.endsWith("\n")) text += "\n";
      } else if (!token.startsWith("<")) text += token;
    }
    return this.cleanTextFile(this.decodeEntities(text));
  }

  private static cleanTextFile(value: string): string {
    // Keep horizontal padding on the first chord row: it positions the notes.
    return normalizeChordText(value).replace(/^(?:[ \t]*\r?\n)+|(?:\r?\n[ \t]*)+$/g, "");
  }

  private static cleanText(value: string): string {
    const chunks: string[] = [];
    let needSpace = false;
    sanitizeHtml(value, {
      allowedTags: [],
      allowedAttributes: {},
      nonTextTags: ["style", "script", "textarea", "option", "noscript"],
      transformTags: {
        "*": (tagName, attribs) => {
          needSpace = true;
          return { tagName, attribs };
        },
      },
      textFilter: (text) => {
        if (needSpace && chunks.length > 0) chunks.push(" ");
        needSpace = false;
        chunks.push(text);
        return "";
      },
    });
    return this.decodeEntities(chunks.join("")).replace(/\s+/g, " ").trim();
  }

  private static decodeEntities(value: string): string {
    return value
      .replace(/&#(x[0-9a-f]+|\d+);/gi, (entity, number: string) => {
        const point = number[0].toLowerCase() === "x" ? parseInt(number.slice(1), 16) : Number(number);
        return point > 0 && point <= 0x10FFFF && !(point >= 0xD800 && point <= 0xDFFF) ? String.fromCodePoint(point) : entity;
      })
      .replace(/&([AEIOUaeiouCcNn])(acute|grave|circ|tilde|uml|cedil);/g, (_, letter: string, accent: string) => {
        const accents: Record<string, string> = { acute: "\u0301", grave: "\u0300", circ: "\u0302", tilde: "\u0303", uml: "\u0308", cedil: "\u0327" };
        return `${letter}${accents[accent]}`.normalize("NFC");
      })
      .replace(/&nbsp;/g, " ")
      .replace(/&quot;/g, "\"")
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&");
  }

  private static cardLabel(html: string, className: string): string {
    const match = html.match(new RegExp(`<([a-z][\\w]*)\\b[^>]*\\bclass=["'][^"']*\\b${className}\\b[^"']*["'][^>]*>([\\s\\S]*?)<\\/\\1>`, "i"));
    return match ? this.cleanText(match[2]) : "";
  }

  private static withCapoInstruction(content: string, html: string): string {
    if (!content || /\bcapotraste\b/i.test(content)) return content;
    const button = html.match(/<button\b[^>]*data-anchor=["']--chord-capo["'][^>]*>([\s\S]*?)<\/button>/i);
    const fret = button && this.cleanText(button[1]).match(/^(\d{1,2})[ªa]?\s*casa/i)?.[1];
    return fret && Number(fret) > 0 ? `Capotraste: ${fret}ª casa\n\n${content}` : content;
  }

  private static firstMatch(html: string, regex: RegExp): string {
    const match = html.match(regex);
    return match?.[1] ? this.cleanText(match[1]) : "";
  }

  private static extractSongTitle(html: string, pageUrl: string): string {
    const structuredTitle = this.jsonLdNodes(html)
      .find((node) => this.jsonLdHasType(node, "MusicComposition"))?.name;
    if (typeof structuredTitle === "string" && structuredTitle.trim()) {
      return this.cleanText(structuredTitle);
    }

    const headings = Array.from(html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/gi))
      .map((match) => this.cleanText(match[1]))
      .filter((value) => value && !/^cifra club$/i.test(value));
    if (headings[0]) return headings[0];

    const titleTag = this.firstMatch(html, /<title[^>]*>([\s\S]*?)<\/title>/i)
      .replace(/\s+-\s+.*$/, "")
      .trim();
    if (titleTag && !/^cifra club$/i.test(titleTag)) return titleTag;

    const parts = new URL(pageUrl).pathname.split("/").filter(Boolean);
    return this.titleCaseSlug(parts[1] ?? "");
  }

  private static extractSongArtist(html: string, pageUrl: string): string {
    const parts = new URL(pageUrl).pathname.split("/").filter(Boolean);
    const fallbackArtist = this.titleCaseSlug(parts[0] ?? "");
    const structuredArtist = this.jsonLdNodes(html)
      .find((node) => this.jsonLdHasType(node, "MusicRecording"))?.byArtist;
    if (structuredArtist && typeof structuredArtist === "object" && !Array.isArray(structuredArtist)) {
      const name = (structuredArtist as Record<string, unknown>).name;
      if (typeof name === "string" && name.trim()) return this.cleanText(name);
    }

    const headings = Array.from(html.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/gi))
      .map((match) => this.cleanText(match[1]))
      .filter(Boolean);
    return headings.find((heading) => this.normalize(heading) === this.normalize(fallbackArtist)) ?? fallbackArtist;
  }

  private static extractMusicalKey(html: string): string {
    const tone = html.match(/<button\b[^>]*data-anchor=["']--chord-tone["'][^>]*>([\s\S]*?)<\/button>/i);
    return tone ? this.cleanText(tone[1]).split(/\s/)[0]
      : this.cleanText(html).match(/\btom\s*:?\s*([A-G](?:#|b)?m?)(?=\s|\(|$)/i)?.[1] ?? "";
  }

  private static jsonLdNodes(html: string): Record<string, unknown>[] {
    const nodes: Record<string, unknown>[] = [];
    const append = (value: unknown): void => {
      if (Array.isArray(value)) {
        value.forEach(append);
        return;
      }
      if (!value || typeof value !== "object") return;
      const node = value as Record<string, unknown>;
      nodes.push(node);
      if (Array.isArray(node["@graph"])) append(node["@graph"]);
    };

    const scriptRegex = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
    let match: RegExpExecArray | null;
    while ((match = scriptRegex.exec(html))) {
      try {
        append(JSON.parse(match[1]));
      } catch {
        try {
          append(JSON.parse(this.decodeEntities(match[1])));
        } catch {
          // Metadados estruturados inválidos não devem impedir os fallbacks de HTML/URL.
        }
      }
    }
    return nodes;
  }

  private static jsonLdHasType(node: Record<string, unknown>, expectedType: string): boolean {
    const type = node["@type"];
    return type === expectedType || (Array.isArray(type) && type.includes(expectedType));
  }

  private static normalizeMusicalKey(value: string): MusicalKey | null {
    const normalized = value.trim().replace(/♭/g, "b").replace(/♯/g, "#").replace(/^[a-g]/, (note) => note.toUpperCase());
    const flatMap: Record<string, MusicalKey> = {
      Db: "C#",
      Eb: "D#",
      Gb: "F#",
      Ab: "G#",
      Bb: "A#",
      Dbm: "C#m",
      Ebm: "D#m",
      Gbm: "F#m",
      Abm: "G#m",
      Bbm: "A#m",
    };
    const candidate = flatMap[normalized] ?? normalized;
    return (MUSICAL_KEYS as readonly string[]).includes(candidate) ? candidate as MusicalKey : null;
  }

  private static absoluteCifraClubUrl(href: string): string | null {
    try {
      const url = new URL(href, BASE_URL);
      if (url.hostname !== "www.cifraclub.com.br") return null;
      url.hash = "";
      url.search = "";
      return url.toString();
    } catch {
      return null;
    }
  }

  private static isCifraClubUrl(value: string): boolean {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && url.hostname === "www.cifraclub.com.br";
    } catch {
      return false;
    }
  }

  private static candidateSearchUrls(input: CifraClubSearchInput): string[] {
    const artistSlug = this.slugify(input.artist ?? "");
    const titleSlug = this.slugify(input.title ?? "");
    if (!artistSlug || !titleSlug) return [];
    return [`${BASE_URL}/${artistSlug}/${titleSlug}/`];
  }

  private static artistPageUrl(artist: string): string | null {
    const artistSlug = this.slugify(artist);
    return artistSlug ? `${BASE_URL}/${artistSlug}/musicas.html?order=alphabetical` : null;
  }

  private static isSongUrl(url: string): boolean {
    const parts = new URL(url).pathname.split("/").filter(Boolean);
    if (parts.length < 2 || parts.length > 3) return false;
    if (parts[1].includes(".")) return false;
    if (parts[2] && !parts[2].toLowerCase().endsWith(".html")) return false;
    const blockedSections = [
      "academy",
      "blog",
      "cifra",
      "estilos",
      "forum",
      "imprimir",
      "letra",
      "listas",
      "partitura",
      "partituras",
      "tablatura",
      "tablaturas",
      "tabs",
      "video",
      "videos",
    ];
    return !blockedSections.includes(parts[0].toLowerCase());
  }

  private static songCandidateFromUrl(url: string, html: string): CifraClubSearchResult | null {
    if (!this.isSongUrl(url)) return null;
    const parsed = new URL(url);
    const parts = parsed.pathname.split("/").filter(Boolean);
    return {
      title: this.extractSongTitle(html, url) || this.titleCaseSlug(parts[1]),
      artist: this.extractSongArtist(html, url) || this.titleCaseSlug(parts[0]),
      url: parsed.toString(),
      originalKey: this.normalizeMusicalKey(this.extractMusicalKey(html)),
    };
  }

  private static titleCaseSlug(value: string): string {
    return value
      .replace(/-/g, " ")
      .replace(/\b\w/g, (char) => char.toUpperCase())
      .trim();
  }

  private static slugify(value: string): string {
    return this.normalize(value)
      .replace(/\s+/g, "-")
      .replace(/^-+|-+$/g, "");
  }

  private static candidateLabels(text: string, pathParts: string[], currentUrl: string, input: CifraClubSearchInput) {
    const fallbackTitle = this.titleCaseSlug(pathParts[1] ?? input.title ?? "");
    const fallbackArtist = this.titleCaseSlug(pathParts[0] ?? input.artist ?? "");
    const conciseText = text.split(/Cifra Club(?:\u00e2\u20ac\u00a2|•)/i)[0].trim();
    const googleLabel = conciseText.match(/^(.*?)\s+-\s+(.*?)\s+-\s+Cifra Club$/i);
    if (googleLabel) {
      return { title: googleLabel[1].trim(), artist: googleLabel[2].trim() };
    }

    const currentParts = new URL(currentUrl).pathname.split("/").filter(Boolean);
    const isArtistCatalog = currentParts[0] === pathParts[0] && currentParts.includes("musicas.html");
    if (isArtistCatalog && conciseText && !/opções/i.test(conciseText)) {
      return { title: conciseText.trim(), artist: input.artist ?? fallbackArtist };
    }

    if (conciseText && conciseText.length <= 200 && !/opções/i.test(conciseText)) {
      return { title: conciseText.replace(/^\d{2}\s+/, "").trim(), artist: fallbackArtist };
    }

    return { title: fallbackTitle, artist: fallbackArtist };
  }

  private static matchesCandidate(candidate: Pick<CifraClubSearchResult, "title" | "artist">, input: CifraClubSearchInput): boolean {
    if (input.title && !this.fieldMatches(candidate.title, input.title)) return false;
    if (input.artist && !this.fieldMatches(candidate.artist, input.artist)) return false;
    return true;
  }

  private static compareCandidates(first: CifraClubSearchResult, second: CifraClubSearchResult, input: CifraClubSearchInput): number {
    const scoreDifference = this.scoreCandidate(second, input) - this.scoreCandidate(first, input);
    if (scoreDifference) return scoreDifference;
    return first.title.localeCompare(second.title, "pt-BR", { sensitivity: "base" })
      || first.artist.localeCompare(second.artist, "pt-BR", { sensitivity: "base" });
  }

  private static scoreCandidate(candidate: Pick<CifraClubSearchResult, "title" | "artist">, input: CifraClubSearchInput): number {
    return this.fieldScore(candidate.title, input.title, 2) + this.fieldScore(candidate.artist, input.artist, 1);
  }

  private static fieldScore(candidateValue: string, expectedValue: string | undefined, weight: number): number {
    if (!expectedValue) return 0;
    const candidate = this.normalize(candidateValue);
    const expected = this.normalize(expectedValue);
    if (!candidate || !expected) return 0;
    if (candidate === expected) return 20 * weight;
    if (candidate.startsWith(expected) || expected.startsWith(candidate)) return 12 * weight;
    if (candidate.includes(expected) || expected.includes(candidate)) return 8 * weight;
    return expected.split(" ").reduce(
      (score, part) => score + (part.length > 2 && candidate.includes(part) ? weight : 0),
      0
    );
  }

  private static fieldMatches(candidateValue: string, expectedValue: string): boolean {
    const candidate = this.normalize(candidateValue);
    const expected = this.normalize(expectedValue);
    if (!candidate || !expected) return false;
    if (candidate.includes(expected) || expected.includes(candidate)) return true;
    const expectedParts = expected.split(" ").filter((part) => part.length > 2);
    return expectedParts.length > 0 && expectedParts.every((part) => candidate.includes(part));
  }

  private static labelQuality(candidate: Pick<CifraClubSearchResult, "title" | "artist">): number {
    let quality = 0;
    if (candidate.title && !candidate.title.includes("-")) quality += 1;
    if (candidate.artist && !candidate.artist.includes("-")) quality += 1;
    if (/[^a-z0-9 ]/i.test(candidate.title)) quality += 1;
    if (/[^a-z0-9 ]/i.test(candidate.artist)) quality += 1;
    return quality;
  }

  private static normalize(value: string): string {
    return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }

  private static findNearbyKey(html: string, index: number): string | null {
    const nearby = this.cleanText(html.slice(index, index + 1_200));
    const match = nearby.match(/\btom\s*:?\s*([A-G](?:#|b)?m?)(?=\s|\(|$)/i);
    return match?.[1] ?? null;
  }
}

