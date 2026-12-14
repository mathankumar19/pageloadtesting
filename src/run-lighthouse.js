import { writeFile, mkdir, access } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as chromeLauncher from 'chrome-launcher';
import lighthouse from 'lighthouse';
import desktopConfig from 'lighthouse/core/config/desktop-config.js';

import { loadSites } from './load-sites.js';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// Mobile uses Lighthouse's own defaults (same as Chrome DevTools): Moto G Power,
// Slow 4G simulated throttling, 45s load timeout. Desktop uses the official
// desktop config. Do not override the user agent — a stale UA makes the site
// serve different HTML than the Chrome you compare against.
const PRESETS = [
  { name: 'mobile',  config: undefined },
  { name: 'desktop', config: desktopConfig },
];

const DELAY_BETWEEN_AUDITS_MS = Number(process.env.AUDIT_DELAY_MS ?? 12000);
const RETRY_ATTEMPTS = Number(process.env.AUDIT_RETRIES ?? 1);
const RETRY_BACKOFF_MS = Number(process.env.AUDIT_RETRY_BACKOFF_MS ?? 30000);
const AUDIT_RUNS = Math.max(1, Number(process.env.AUDIT_RUNS ?? 1));

function timestamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const pad3 = (n) => String(n).padStart(3, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}_${pad3(d.getMilliseconds())}`;
}

function sanitize(part) {
  return String(part).replace(/[^A-Za-z0-9._-]+/g, '_');
}

function sleep(ms) {
  return new Promise((res) => setTimeout(res, ms));
}

async function resolveChromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  try {
    await access(macChrome);
    return macChrome;
  } catch {}
  try {
    const puppeteer = await import('puppeteer');
    return puppeteer.default.executablePath();
  } catch {
    return undefined;
  }
}

function filterSitesByNames(sites, requestedNames) {
  if (requestedNames.length === 0) return sites;
  const wanted = new Set(requestedNames.map((n) => n.toLowerCase()));
  const available = new Set(sites.map((s) => s.name.toLowerCase()));
  const unknown = [...wanted].filter((n) => !available.has(n));
  if (unknown.length) {
    const availList = [...available].sort().join(', ');
    throw new Error(`Unknown site name(s): ${unknown.join(', ')}. Available: ${availList}`);
  }
  return sites.filter((s) => wanted.has(s.name.toLowerCase()));
}

const KNOWN_BOOL_FLAGS = new Set(['--mobile', '--desktop']);
const KNOWN_VALUE_FLAGS = new Set(['--page', '--lang']);

function parseCliArgs(argv) {
  const brands = [];
  const presetFlags = new Set();
  const pageFilters = new Set();
  const langFilters = new Set();
  const valueTargets = { '--page': pageFilters, '--lang': langFilters };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      brands.push(a);
      continue;
    }
    const eqIdx = a.indexOf('=');
    const flagName = eqIdx >= 0 ? a.slice(0, eqIdx) : a;
    if (KNOWN_BOOL_FLAGS.has(flagName)) {
      if (eqIdx >= 0) throw new Error(`Flag ${flagName} does not take a value`);
      presetFlags.add(flagName.slice(2));
    } else if (KNOWN_VALUE_FLAGS.has(flagName)) {
      let value;
      if (eqIdx >= 0) {
        value = a.slice(eqIdx + 1);
      } else {
        value = argv[++i];
        if (value === undefined || value.startsWith('--')) {
          throw new Error(`Flag ${flagName} requires a value (e.g. ${flagName} home)`);
        }
      }
      const target = valueTargets[flagName];
      for (const v of value.split(',')) {
        const trimmed = v.trim();
        if (trimmed) target.add(trimmed.toLowerCase());
      }
    } else {
      throw new Error(`Unknown flag: ${flagName}. Known flags: --mobile, --desktop, --page, --lang`);
    }
  }
  return { brands, presetFlags, pageFilters, langFilters };
}

function filterPresets(presets, presetFlags) {
  if (presetFlags.size === 0) return presets;
  return presets.filter((p) => presetFlags.has(p.name));
}

function filterSitesByPages(sites, pageFilters) {
  if (pageFilters.size === 0) return sites;
  const available = new Set(sites.map((s) => s.page.toLowerCase()));
  const unknown = [...pageFilters].filter((p) => !available.has(p));
  if (unknown.length) {
    const availList = [...available].sort().join(', ');
    throw new Error(`Unknown page(s): ${unknown.join(', ')}. Available: ${availList}`);
  }
  return sites.filter((s) => pageFilters.has(s.page.toLowerCase()));
}

function filterSitesByLanguages(sites, langFilters) {
  if (langFilters.size === 0) return sites;
  const available = new Set(sites.map((s) => s.language.toLowerCase()));
  const unknown = [...langFilters].filter((l) => !available.has(l));
  if (unknown.length) {
    const availList = [...available].sort().join(', ');
    throw new Error(`Unknown language(s): ${unknown.join(', ')}. Available: ${availList}`);
  }
  return sites.filter((s) => langFilters.has(s.language.toLowerCase()));
}

// Chrome DevTools audits a real window. Match that locally. On CI (Netlify)
// there is no display, so stay headless unless AUDIT_HEADLESS is set explicitly.
const HEADLESS = process.env.AUDIT_HEADLESS != null
  ? process.env.AUDIT_HEADLESS !== '0'
  : Boolean(process.env.CI || process.env.NETLIFY);

// Default is a fresh profile per audit: it completes reliably. The persistent
// profile (AUDIT_PROFILE=1) hung in headless runs and is opt-in only.
const PROFILE_DIR = join(projectRoot, '.chrome-scan-profile');
const USE_PROFILE = process.env.AUDIT_PROFILE === '1';

async function launchChrome(chromePath) {
  return chromeLauncher.launch({
    chromePath,
    userDataDir: USE_PROFILE ? PROFILE_DIR : undefined,
    // DevTools Lighthouse runs in a normal Chrome window. Headless is the
    // default here so a long scan does not steal the screen; set
    // AUDIT_HEADLESS=0 for a headed run that matches DevTools more closely.
    // --ignore-certificate-errors is only so local HTTPS (self-signed) loads.
    chromeFlags: [
      ...(HEADLESS ? ['--headless=new'] : []),
      '--ignore-certificate-errors',
    ],
  });
}

async function runAudit({ url, port, preset, blockUrls, disableStorageReset = false }) {
  const options = {
    logLevel: 'error',
    output: 'html',
    port,
    ...(disableStorageReset ? { disableStorageReset: true } : {}),
    // Per-site request blocking (sites.json `blockUrls`), e.g. to keep a
    // third-party promo banner out of the measured page.
    ...(blockUrls?.length ? { blockedUrlPatterns: blockUrls } : {}),
  };
  const result = await lighthouse(url, options, preset.config);
  if (!result) throw new Error('Lighthouse returned no result');
  return result;
}

const CART_PAGES = new Set(['cart', 'checkout']);

async function selectFirstVariant(page, kind) {
  return page.evaluate((variantKind) => {
    const isVisible = (el) => {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return false;
      const style = window.getComputedStyle(el);
      return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
    };
    const isDisabled = (el) => {
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') return true;
      const cls = String(el.className || '').toLowerCase();
      return /\b(disabled|out[-_]?of[-_]?stock|sold[-_]?out|unavailable|oos)\b/.test(cls);
    };
    const isSelected = (el) => {
      if (el.checked) return true;
      if (el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-pressed') === 'true' || el.getAttribute('aria-selected') === 'true') {
        return true;
      }
      const cls = String(el.className || '').toLowerCase();
      return /\b(selected|active|checked)\b/.test(cls);
    };

    const containerSelectors = variantKind === 'color'
      ? [
          '[class*="color" i]', '[class*="colour" i]', '[class*="swatch" i]',
          '[id*="color" i]', '[id*="colour" i]', '[id*="swatch" i]',
          '[data-testid*="color" i]', '[data-testid*="swatch" i]',
        ]
      : [
          '[class*="size" i]', '[id*="size" i]', '[data-testid*="size" i]',
          '[aria-label*="size" i]',
        ];

    const ignoreText = variantKind === 'size'
      ? /size\s*(guide|chart|info|help)|جدول\s*المقاسات/i
      : /add\s*to\s*(basket|cart|bag)|buy\s*now|wishlist|favou?rite/i;

    const containers = [...document.querySelectorAll(containerSelectors.join(','))];

    // Handle native <select> dropdowns first (e.g. size/color dropdown)
    for (const container of containers) {
      const select = container.tagName === 'SELECT' ? container : container.querySelector('select');
      if (!select || !isVisible(select) || isDisabled(select)) continue;
      const opts = [...select.options].filter((o) => o.value && !o.disabled && !/select|choose|اختر/i.test(o.textContent || ''));
      if (opts.length > 0) {
        select.value = opts[0].value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        return (opts[0].textContent || opts[0].value).trim();
      }
    }

    // Collect interactive options inside matching containers
    const seen = new Set();
    const candidates = [];
    for (const container of containers) {
      const els = container.querySelectorAll('button, a, [role="radio"], [role="option"], input[type="radio"], label, li');
      for (const el of els) {
        if (seen.has(el)) continue;
        seen.add(el);
        if (!isVisible(el) || isDisabled(el)) continue;
        const text = (el.innerText || el.textContent || el.getAttribute('aria-label') || el.getAttribute('title') || '').trim();
        if (text && ignoreText.test(text)) continue;
        // Skip large wrapper <li> elements that contain other interactive elements
        if (el.tagName === 'LI' && el.querySelector('button, a, input, label')) continue;
        candidates.push({ el, text });
      }
    }

    if (candidates.length === 0) return null;
    const already = candidates.find((c) => isSelected(c.el));
    if (already) return `${already.text || variantKind} (already selected)`;

    const first = candidates[0];
    first.el.scrollIntoView({ block: 'center' });
    first.el.click();
    return first.text || first.el.getAttribute('data-value') || variantKind;
  }, kind);
}

async function ensureItemInCart({ port, pdpUrls }) {
  const urls = Array.isArray(pdpUrls) ? pdpUrls : [pdpUrls];
  const puppeteer = await import('puppeteer');
  const browser = await puppeteer.default.connect({ browserURL: `http://127.0.0.1:${port}` });
  let page;
  let addedCount = 0;
  try {
    page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });

    for (const pdpUrl of urls) {
      try {
        await page.goto(pdpUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await sleep(3000);

        // Select 1st available color variant if present
        const pickedColor = await selectFirstVariant(page, 'color');
        if (pickedColor) {
          console.log(`  ↳ Selected color: "${pickedColor}"`);
          await sleep(1000);
        }

        // Select 1st available size variant if present
        const pickedSize = await selectFirstVariant(page, 'size');
        if (pickedSize) {
          console.log(`  ↳ Selected size: "${pickedSize}"`);
          await sleep(1000);
        }

        // Find and click the visible "Add to Basket / Cart / Bag" button
        const clicked = await page.evaluate(() => {
          const patterns = [/add\s*to\s*basket/i, /add\s*to\s*cart/i, /add\s*to\s*bag/i, /أضف\s*إلى\s*السلة/];
          const candidates = [...document.querySelectorAll('button, a, [role="button"]')];
          for (const el of candidates) {
            const text = (el.innerText || el.textContent || el.getAttribute('aria-label') || '').trim();
            if (!text) continue;
            if (!patterns.some((re) => re.test(text))) continue;
            const rect = el.getBoundingClientRect();
            if (rect.width === 0 || rect.height === 0) continue;
            if (el.disabled) continue;
            el.scrollIntoView({ block: 'center' });
            el.click();
            return text;
          }
          return null;
        });

        if (clicked) {
          addedCount += 1;
          console.log(`  ↳ Added item to basket via "${clicked}" on ${pdpUrl}`);
          await sleep(3500);
        } else {
          console.log(`  ↳ Warning: could not find "Add to Basket" button on ${pdpUrl}`);
        }
      } catch (err) {
        console.log(`  ↳ Warning: add-to-basket failed on ${pdpUrl}: ${err.message}`);
      }
    }
    return addedCount > 0;
  } finally {
    if (page) await page.close().catch(() => {});
    await browser.disconnect();
  }
}

async function auditWithRetries({ site, preset, port, label, disableStorageReset = false }) {
  let lastError = null;
  for (let attempt = 1; attempt <= RETRY_ATTEMPTS + 1; attempt++) {
    const suffix = attempt > 1 ? ` (retry ${attempt - 1}/${RETRY_ATTEMPTS})` : '';
    process.stdout.write(`${label}${suffix} ... `);
    const start = Date.now();
    try {
      const result = await runAudit({ url: site.url, port, preset, blockUrls: site.blockUrls, disableStorageReset });
      const cats = result.lhr.categories;
      const perf = Math.round((cats.performance?.score ?? 0) * 100);
      const secs = ((Date.now() - start) / 1000).toFixed(1);
      if (perf === 0 && attempt <= RETRY_ATTEMPTS) {
        console.log(`perf 0 (soft-fail, will retry in ${RETRY_BACKOFF_MS / 1000}s) (${secs}s)`);
        lastError = new Error('perf=0 (likely blocked or empty response)');
        await sleep(RETRY_BACKOFF_MS);
        continue;
      }
      const a11y = Math.round((cats.accessibility?.score ?? 0) * 100);
      const bp = Math.round((cats['best-practices']?.score ?? 0) * 100);
      const seo = Math.round((cats.seo?.score ?? 0) * 100);
      const lcp = result.lhr.audits['largest-contentful-paint']?.displayValue ?? null;
      const cls = result.lhr.audits['cumulative-layout-shift']?.displayValue ?? null;
      const tbt = result.lhr.audits['total-blocking-time']?.displayValue ?? null;
      console.log(`perf ${perf}  LCP ${lcp ?? 'n/a'}  CLS ${cls ?? 'n/a'}  (${secs}s)`);
      return { ok: true, data: { perf, a11y, bestPractices: bp, seo, lcp, cls, tbt, report: result.report } };
    } catch (err) {
      const secs = ((Date.now() - start) / 1000).toFixed(1);
      lastError = err;
      if (attempt <= RETRY_ATTEMPTS) {
        console.log(`FAILED (${secs}s) - ${err.message} (retrying in ${RETRY_BACKOFF_MS / 1000}s)`);
        await sleep(RETRY_BACKOFF_MS);
        continue;
      }
      console.log(`FAILED (${secs}s) - ${err.message}`);
    }
  }
  return { ok: false, error: lastError };
}

async function auditWithMedian({ site, preset, port, label, disableStorageReset = false }) {
  if (AUDIT_RUNS === 1) {
    return auditWithRetries({ site, preset, port, label, disableStorageReset });
  }
  const results = [];
  let lastError = null;
  for (let i = 1; i <= AUDIT_RUNS; i++) {
    const outcome = await auditWithRetries({
      site,
      preset,
      port,
      label: `${label} [run ${i}/${AUDIT_RUNS}]`,
      disableStorageReset,
    });
    if (outcome.ok) results.push(outcome.data);
    else lastError = outcome.error;
  }
  if (results.length === 0) return { ok: false, error: lastError };
  results.sort((a, b) => a.perf - b.perf);
  const median = results[Math.floor(results.length / 2)];
  const scores = results.map((r) => r.perf).join(', ');
  console.log(`  ↳ median of [${scores}] → perf ${median.perf}`);
  return { ok: true, data: median };
}

async function main() {
  const { brands, presetFlags, pageFilters, langFilters } = parseCliArgs(process.argv.slice(2));
  const allSites = await loadSites(join(projectRoot, 'sites.json'));
  const brandFiltered = filterSitesByNames(allSites, brands);
  const pageFiltered = filterSitesByPages(brandFiltered, pageFilters);
  const sites = filterSitesByLanguages(pageFiltered, langFilters);
  const presets = filterPresets(PRESETS, presetFlags);
  if (sites.length === 0) {
    throw new Error('No entries remain after filters. Check your brand and --page values against sites.json.');
  }
  const runId = timestamp();
  const runFolder = join(projectRoot, 'reports', runId);
  await mkdir(runFolder, { recursive: true });
  console.log(`Reports folder: ${runFolder}`);
  if (brands.length) {
    const selected = [...new Set(sites.map((s) => s.name))].join(', ');
    console.log(`Brand filter:  ${selected}  (${sites.length}/${allSites.length} entries)`);
  }
  if (pageFilters.size) {
    console.log(`Page filter:    ${[...pageFilters].join(', ')}`);
  }
  if (langFilters.size) {
    console.log(`Lang filter:    ${[...langFilters].join(', ')}`);
  }
  if (presetFlags.size) {
    console.log(`Preset filter:  ${presets.map((p) => p.name).join(', ')}`);
  }
  console.log();

  const chromePath = await resolveChromePath();
  if (chromePath) console.log(`Using Chrome at: ${chromePath} (${HEADLESS ? 'headless' : 'headed, same as DevTools'}) — single shared browser`);
  console.log(`Delay between audits: ${DELAY_BETWEEN_AUDITS_MS}ms  ·  retries per audit: ${RETRY_ATTEMPTS}\n`);

  const total = sites.reduce((sum, s) => sum + (s.urls ? s.urls.length : 1), 0) * presets.length;
  const summary = { runId, startedAt: new Date().toISOString(), sites: [] };
  let done = 0;
  const failures = [];

  const avg = (arr) => Math.round(arr.reduce((a, b) => a + b, 0) / arr.length);

  // Map brand+language -> PDP URL(s) so cart & checkout can auto-add item(s)
  const pdpByBrandLang = new Map();
  for (const s of allSites) {
    if (s.page.toLowerCase() === 'pdp') {
      pdpByBrandLang.set(`${s.name.toLowerCase()}:${s.language.toLowerCase()}`, s.urls ?? [s.url]);
    }
  }
  const cartReady = new Set();

  const chrome = await launchChrome(chromePath);
  const cleanup = () => { try { chrome.kill(); } catch {} };
  process.on('SIGINT', () => { cleanup(); process.exit(130); });
  process.on('SIGTERM', () => { cleanup(); process.exit(143); });

  try {
    for (const site of sites) {
      const urls = site.urls ?? [site.url];
      const isCartFlow = CART_PAGES.has(site.page.toLowerCase());
      if (isCartFlow) {
        const key = `${site.name.toLowerCase()}:${site.language.toLowerCase()}`;
        if (!cartReady.has(key)) {
          const pdpUrls = pdpByBrandLang.get(key);
          if (pdpUrls?.length) {
            await ensureItemInCart({ port: chrome.port, pdpUrls });
          }
          cartReady.add(key);
        }
      }

      const siteRow = {
        name: site.name,
        language: site.language,
        page: site.page,
        url: site.url,
        ...(urls.length > 1 ? { urls } : {}),
        mobile: null,
        desktop: null,
      };
      for (const preset of presets) {
        if (urls.length === 1) {
          done += 1;
          const label = `[${done}/${total}] ${site.name}/${site.page}/${site.language}/${preset.name}`;
          const filename = `${sanitize(site.name)}-${sanitize(site.page)}-${sanitize(site.language)}-${preset.name}.html`;
          const outcome = await auditWithMedian({ site, preset, port: chrome.port, label, disableStorageReset: isCartFlow });
          if (outcome.ok) {
            const { report, ...metrics } = outcome.data;
            await writeFile(join(runFolder, filename), report);
            siteRow[preset.name] = { file: filename, ...metrics };
          } else {
            const errMsg = outcome.error?.message ?? 'unknown error';
            failures.push({ site: site.name, page: site.page, language: site.language, preset: preset.name, error: errMsg });
            siteRow[preset.name] = { file: null, error: errMsg };
          }
          if (done < total && DELAY_BETWEEN_AUDITS_MS > 0) {
            await sleep(DELAY_BETWEEN_AUDITS_MS);
          }
        } else {
          const subReports = [];
          for (let idx = 0; idx < urls.length; idx++) {
            done += 1;
            const u = urls[idx];
            const label = `[${done}/${total}] ${site.name}/${site.page}#${idx + 1}/${site.language}/${preset.name}`;
            const filename = `${sanitize(site.name)}-${sanitize(site.page)}-${idx + 1}-${sanitize(site.language)}-${preset.name}.html`;
            const outcome = await auditWithMedian({ site: { ...site, url: u }, preset, port: chrome.port, label, disableStorageReset: isCartFlow });
            if (outcome.ok) {
              const { report, ...metrics } = outcome.data;
              await writeFile(join(runFolder, filename), report);
              subReports.push({ url: u, file: filename, ...metrics });
            } else {
              const errMsg = outcome.error?.message ?? 'unknown error';
              failures.push({ site: site.name, page: `${site.page}#${idx + 1}`, language: site.language, preset: preset.name, error: errMsg });
            }
            if (done < total && DELAY_BETWEEN_AUDITS_MS > 0) {
              await sleep(DELAY_BETWEEN_AUDITS_MS);
            }
          }
          if (subReports.length > 0) {
            const perf = avg(subReports.map((r) => r.perf));
            const a11y = avg(subReports.map((r) => r.a11y));
            const bestPractices = avg(subReports.map((r) => r.bestPractices));
            const seo = avg(subReports.map((r) => r.seo));
            console.log(`  ↳ average of ${subReports.length}/${urls.length} ${site.page} URLs (${preset.name}): perf ${perf}  a11y ${a11y}  bp ${bestPractices}  seo ${seo}`);
            siteRow[preset.name] = {
              file: subReports[0].file,
              perf,
              a11y,
              bestPractices,
              seo,
              lcp: null,
              cls: null,
              tbt: null,
              reports: subReports,
            };
          } else {
            siteRow[preset.name] = { file: null, error: 'All URLs failed' };
          }
        }
      }
      summary.sites.push(siteRow);
    }
  } finally {
    await chrome.kill();
  }

  summary.finishedAt = new Date().toISOString();
  summary.failures = failures;
  await writeFile(join(runFolder, 'summary.json'), JSON.stringify(summary, null, 2));

  console.log(`\nDone. Reports saved to: ${runFolder}`);
  if (failures.length) {
    console.log(`\n${failures.length} audit(s) failed:`);
    for (const f of failures) {
      console.log(`  - ${f.site}/${f.page}/${f.language}/${f.preset}: ${f.error}`);
    }
    process.exitCode = 2;
  }
}

main().catch((err) => {
  console.error('\nFatal error:', err);
  process.exit(1);
});
