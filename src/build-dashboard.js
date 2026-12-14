import { readFile, writeFile, mkdir, readdir, copyFile, stat, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadSites } from './load-sites.js';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const reportsRoot = join(projectRoot, 'reports');
const distRoot = join(projectRoot, 'dist');
const distReports = join(distRoot, 'reports');
const distRuns = join(distRoot, 'runs');
const sitesJsonPath = join(projectRoot, 'sites.json');

async function findAllCompletedRuns() {
  const entries = await readdir(reportsRoot, { withFileTypes: true });
  const runFolders = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
  const runs = [];
  for (const runId of runFolders) {
    try {
      const summaryPath = join(reportsRoot, runId, 'summary.json');
      await stat(summaryPath);
      const summary = JSON.parse(await readFile(summaryPath, 'utf8'));
      runs.push({ runId, summary });
    } catch {}
  }
  runs.reverse();
  return runs;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

function scoreClass(score) {
  if (score == null) return 'na';
  if (score >= 90) return 'good';
  if (score >= 50) return 'avg';
  return 'poor';
}

function scoreCell(v) {
  return v == null
    ? '<td class="score"><span class="badge na">—</span></td>'
    : `<td class="score"><span class="badge ${scoreClass(v)}">${v}</span></td>`;
}

function cell(preset, runId, linkBase, reportPathBase) {
  if (!preset) {
    return '<td class="score"><span class="badge na">—</span></td>'.repeat(4) + '<td class="link"><span class="muted">—</span></td>';
  }
  if (preset.error) {
    return `<td class="score" colspan="4" title="${escapeHtml(preset.error)}"><span class="badge poor">error</span></td><td class="link"><span class="muted">—</span></td>`;
  }
  if (Array.isArray(preset.reports) && preset.reports.length > 1) {
    const links = preset.reports.map((r, i) => {
      const link = `${linkBase}${runId}/${escapeHtml(r.file)}`;
      const title = `#${i + 1}: ${r.url} (Perf ${r.perf}, A11y ${r.a11y}, BP ${r.bestPractices}, SEO ${r.seo})`;
      return `<a href="${link}" class="action-link" target="_blank" rel="noopener" title="${escapeHtml(title)}">#${i + 1} ↗</a>`;
    }).join('');
    return (
      scoreCell(preset.perf) +
      scoreCell(preset.a11y) +
      scoreCell(preset.bestPractices) +
      scoreCell(preset.seo) +
      `<td class="link">${links}</td>`
    );
  }
  const link = `${linkBase}${runId}/${escapeHtml(preset.file)}`;
  const reportPath = `${reportPathBase}${runId}/${preset.file}`;
  const pdfHref = `/api/pdf?path=${encodeURIComponent(reportPath)}`;
  return (
    scoreCell(preset.perf) +
    scoreCell(preset.a11y) +
    scoreCell(preset.bestPractices) +
    scoreCell(preset.seo) +
    `<td class="link">` +
      `<a href="${link}" class="action-link" target="_blank" rel="noopener">Open ↗</a>` +
      `<a href="${pdfHref}" class="action-link pdf-link" data-pdf-report data-report-url="${link}">PDF ↓</a>` +
    `</td>`
  );
}

const BASE_CSS = `
  :root {
    color-scheme: light dark;
    --bg: #f8fafc;
    --surface: #ffffff;
    --surface-subtle: #f1f5f9;
    --border: #e2e8f0;
    --border-strong: #cbd5e1;
    --text: #0f172a;
    --text-secondary: #475569;
    --text-muted: #94a3b8;
    --accent: #2563eb;
    --accent-hover: #1d4ed8;
    --accent-soft: #eff6ff;
    --accent-border: #bfdbfe;
    --good-fg: #047857;
    --good-bg: #ecfdf5;
    --good-border: #a7f3d0;
    --avg-fg: #b45309;
    --avg-bg: #fffbeb;
    --avg-border: #fde68a;
    --poor-fg: #be123c;
    --poor-bg: #fff1f2;
    --poor-border: #fecdd3;
    --na-fg: #64748b;
    --na-bg: #f1f5f9;
    --na-border: #e2e8f0;
    --purple-fg: #6d28d9;
    --purple-bg: #f5f3ff;
    --shadow-sm: 0 1px 2px rgba(15, 23, 42, 0.05);
    --shadow-md: 0 4px 12px rgba(15, 23, 42, 0.06);
    --radius: 12px;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #09090b;
      --surface: #121216;
      --surface-subtle: #18181d;
      --border: #27272f;
      --border-strong: #3a3a45;
      --text: #f4f4f5;
      --text-secondary: #a1a1aa;
      --text-muted: #71717a;
      --accent: #3b82f6;
      --accent-hover: #60a5fa;
      --accent-soft: rgba(59, 130, 246, 0.14);
      --accent-border: rgba(59, 130, 246, 0.35);
      --good-fg: #34d399;
      --good-bg: rgba(16, 185, 129, 0.12);
      --good-border: rgba(16, 185, 129, 0.28);
      --avg-fg: #fbbf24;
      --avg-bg: rgba(245, 158, 11, 0.12);
      --avg-border: rgba(245, 158, 11, 0.28);
      --poor-fg: #fb7185;
      --poor-bg: rgba(244, 63, 94, 0.12);
      --poor-border: rgba(244, 63, 94, 0.28);
      --na-fg: #71717a;
      --na-bg: rgba(113, 113, 122, 0.12);
      --na-border: rgba(113, 113, 122, 0.22);
      --purple-fg: #a78bfa;
      --purple-bg: rgba(139, 92, 246, 0.14);
      --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.35);
      --shadow-md: 0 6px 18px rgba(0, 0, 0, 0.45);
    }
  }
  * { box-sizing: border-box; }
  body {
    font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
    margin: 0;
    background: var(--bg);
    color: var(--text);
    -webkit-font-smoothing: antialiased;
  }
  .container {
    max-width: 1440px;
    margin: 0 auto;
    padding: 24px 28px 48px;
  }
  .topbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    margin-bottom: 24px;
    padding-bottom: 18px;
    border-bottom: 1px solid var(--border);
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .brand-icon {
    width: 36px;
    height: 36px;
    border-radius: 10px;
    background: linear-gradient(135deg, #2563eb, #7c3aed);
    color: #fff;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 18px;
    box-shadow: var(--shadow-sm);
    flex-shrink: 0;
  }
  .brand h1 {
    margin: 0;
    font-size: 20px;
    font-weight: 700;
    letter-spacing: -0.02em;
    line-height: 1.2;
  }
  .brand .subtitle {
    font-size: 12.5px;
    color: var(--text-secondary);
    margin-top: 2px;
  }
  .nav-actions {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }
  .nav {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    background: var(--surface-subtle);
    padding: 4px;
    border-radius: 10px;
    border: 1px solid var(--border);
  }
  .nav a, .nav .active {
    padding: 6px 12px;
    border-radius: 7px;
    font-size: 13px;
    font-weight: 500;
    text-decoration: none;
    color: var(--text-secondary);
    transition: background 0.15s, color 0.15s;
  }
  .nav a:hover {
    color: var(--text);
    background: rgba(127, 127, 127, 0.08);
  }
  .nav .active {
    background: var(--surface);
    color: var(--text);
    font-weight: 600;
    box-shadow: var(--shadow-sm);
  }
  button.pdf-btn {
    background: var(--surface);
    border: 1px solid var(--border-strong);
    border-radius: 9px;
    padding: 7px 14px;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    color: var(--text);
    box-shadow: var(--shadow-sm);
    transition: background 0.15s, border-color 0.15s;
  }
  button.pdf-btn:hover {
    background: var(--surface-subtle);
    border-color: var(--accent);
  }
  .meta-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 16px;
    margin-bottom: 20px;
    font-size: 13px;
    color: var(--text-secondary);
  }
  .meta-bar .run-pill {
    font-family: ui-monospace, "SF Mono", Consolas, monospace;
    font-size: 12px;
    font-weight: 600;
    padding: 3px 9px;
    border-radius: 6px;
    background: var(--surface);
    border: 1px solid var(--border);
    color: var(--text);
  }
  .fail { color: var(--poor-fg); font-weight: 600; }
  .muted { color: var(--text-muted); }

  /* KPI Summary Cards */
  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
    gap: 14px;
    margin-bottom: 20px;
  }
  .kpi-card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 16px 18px;
    box-shadow: var(--shadow-sm);
  }
  .kpi-label {
    font-size: 12px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-secondary);
    margin-bottom: 8px;
  }
  .kpi-value {
    font-size: 28px;
    font-weight: 700;
    letter-spacing: -0.02em;
    line-height: 1.1;
    font-variant-numeric: tabular-nums;
  }
  .kpi-value.good { color: var(--good-fg); }
  .kpi-value.avg { color: var(--avg-fg); }
  .kpi-value.poor { color: var(--poor-fg); }
  .kpi-sub {
    font-size: 12px;
    color: var(--text-muted);
    margin-top: 6px;
  }

  /* Filter Toolbar */
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    margin-bottom: 14px;
  }
  .search-input {
    flex: 1 1 240px;
    max-width: 360px;
    padding: 8px 12px;
    border-radius: 9px;
    border: 1px solid var(--border-strong);
    background: var(--surface);
    color: var(--text);
    font-size: 13px;
    outline: none;
    transition: border-color 0.15s, box-shadow 0.15s;
  }
  .search-input:focus {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }
  .filter-select {
    padding: 8px 12px;
    border-radius: 9px;
    border: 1px solid var(--border-strong);
    background: var(--surface);
    color: var(--text);
    font-size: 13px;
    cursor: pointer;
  }
  .row-count {
    margin-left: auto;
    font-size: 12.5px;
    color: var(--text-secondary);
  }

  /* Table Card */
  .table-card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    box-shadow: var(--shadow-md);
    overflow: hidden;
  }
  .table-scroll {
    overflow-x: auto;
  }
  table {
    border-collapse: collapse;
    width: 100%;
    font-variant-numeric: tabular-nums;
  }
  thead th {
    text-align: left;
    background: var(--surface-subtle);
    padding: 11px 12px;
    font-weight: 600;
    font-size: 11.5px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-secondary);
    border-bottom: 1px solid var(--border);
    position: sticky;
    top: 0;
    z-index: 2;
    white-space: nowrap;
  }
  thead th.group {
    text-align: center;
    border-left: 1px solid var(--border);
  }
  tbody td {
    padding: 11px 12px;
    border-bottom: 1px solid var(--border);
    vertical-align: middle;
  }
  tbody tr:last-child td { border-bottom: 0; }
  tbody tr:hover { background: var(--surface-subtle); }
  td.name { font-weight: 600; white-space: nowrap; }
  td.name a { color: var(--accent); text-decoration: none; }
  td.name a:hover { text-decoration: underline; }
  td.page { font-weight: 500; text-transform: capitalize; color: var(--text); white-space: nowrap; }
  td.lang { white-space: nowrap; }
  .lang-pill {
    display: inline-block;
    padding: 2px 7px;
    border-radius: 5px;
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    background: var(--surface-subtle);
    color: var(--text-secondary);
    border: 1px solid var(--border);
  }
  td.url { max-width: 280px; }
  td.url a {
    color: var(--text-secondary);
    text-decoration: none;
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 12.5px;
  }
  td.url a:hover { color: var(--accent); text-decoration: underline; }
  td.score {
    text-align: center;
    border-left: 1px solid var(--border);
    padding: 8px 6px;
  }
  .badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 36px;
    padding: 3px 8px;
    border-radius: 999px;
    font-weight: 700;
    font-size: 12.5px;
    line-height: 1.2;
    border: 1px solid transparent;
  }
  .badge.good { color: var(--good-fg); background: var(--good-bg); border-color: var(--good-border); }
  .badge.avg  { color: var(--avg-fg);  background: var(--avg-bg);  border-color: var(--avg-border); }
  .badge.poor { color: var(--poor-fg); background: var(--poor-bg); border-color: var(--poor-border); }
  .badge.na   { color: var(--na-fg);   background: var(--na-bg);   border-color: var(--na-border); font-weight: 500; }
  .latest-tag {
    display: inline-block;
    margin-left: 8px;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    background: var(--good-bg);
    color: var(--good-fg);
    border: 1px solid var(--good-border);
  }
  td.metric { text-align: right; color: var(--text-secondary); font-size: 13px; }
  td.link { white-space: nowrap; border-left: 1px solid var(--border); }
  .action-link {
    display: inline-block;
    padding: 4px 8px;
    border-radius: 6px;
    font-size: 12px;
    font-weight: 600;
    text-decoration: none;
    color: var(--accent);
    background: var(--accent-soft);
    margin-right: 4px;
    transition: opacity 0.15s;
  }
  .action-link:hover { opacity: 0.8; }
  .action-link.pdf-link {
    color: var(--purple-fg);
    background: var(--purple-bg);
    margin-right: 0;
  }
  @media print {
    body { background: #fff; color: #000; }
    .container { padding: 12px; max-width: none; }
    .nav-actions, .toolbar, .pdf-link { display: none !important; }
    .table-card, .kpi-card { box-shadow: none; border-color: #ddd; }
    thead th { position: static; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .badge { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    td.url { max-width: none; }
    td.url a { white-space: normal; word-break: break-all; color: inherit; }
  }
`;

function navBar({ active, depth, runCount, showPdf = true }) {
  const prefix = '../'.repeat(depth);
  const items = [
    { key: 'latest',  label: 'Latest',               href: `${prefix}index.html` },
    { key: 'history', label: `All runs (${runCount})`, href: `${prefix}history.html` },
    { key: 'control', label: 'Control',              href: `${prefix}control` },
  ];
  const linksHtml = items
    .map((it) => (it.key === active ? `<span class="active">${it.label}</span>` : `<a href="${it.href}">${it.label}</a>`))
    .join('');
  const pdfBtn = showPdf ? `<button type="button" class="pdf-btn" onclick="window.print()">Download PDF</button>` : '';
  return `<div class="nav-actions"><nav class="nav">${linksHtml}</nav>${pdfBtn}</div>`;
}

const PDF_LINK_SCRIPT = `
<script>
(() => {
  // The per-report /api/pdf endpoint (Puppeteer-based) only exists when the local
  // dev server is running. On any other host (e.g. a Netlify deploy of dist/),
  // open the raw Lighthouse HTML in a new tab and trigger the browser's print
  // dialog so "Save as PDF" produces the same full report the local endpoint does.
  const isLocal = ['localhost', '127.0.0.1', '0.0.0.0'].includes(location.hostname) || location.hostname.endsWith('.local');
  if (!isLocal) {
    for (const el of document.querySelectorAll('[data-pdf-report]')) {
      const reportUrl = el.getAttribute('data-report-url');
      if (!reportUrl) continue;
      el.setAttribute('href', reportUrl);
      el.setAttribute('target', '_blank');
      el.setAttribute('rel', 'noopener');
      el.setAttribute('title', 'Open full report and print as PDF');
      el.addEventListener('click', (e) => {
        e.preventDefault();
        const w = window.open(reportUrl, '_blank');
        if (!w) return;
        // Lighthouse HTML renders its content via JS on load, so we wait a beat
        // after 'load' to let it paint before invoking the print dialog.
        const doPrint = () => {
          setTimeout(() => {
            try { w.focus(); w.print(); } catch (_) {}
          }, 800);
        };
        w.addEventListener('load', doPrint, { once: true });
      });
    }
  }
})();
</script>
`;

// Run ID with the brand(s) covered by that run appended in brackets,
// e.g. "2026-09-10_165531_294 (emax)". Brands come from the run's own sites.
function runLabel(summary) {
  const brands = [...new Set((summary.sites ?? []).map((s) => s.name).filter(Boolean))];
  return brands.length ? `${summary.runId} (${brands.join(', ')})` : summary.runId;
}

function avgScore(values) {
  const valid = values.filter((v) => typeof v === 'number');
  if (valid.length === 0) return null;
  return Math.round(valid.reduce((a, b) => a + b, 0) / valid.length);
}

function renderRunDashboard(summary, opts) {
  const { linkBase, active, depth, runCount } = opts;
  // PDF endpoint is server-hosted, always addressed by path-relative-to-dist.
  const reportPathBase = 'reports/';

  const brands = [...new Set(summary.sites.map((s) => s.name))];
  const pages  = [...new Set(summary.sites.map((s) => s.page ?? '—'))];
  const langs  = [...new Set(summary.sites.map((s) => s.language))];

  const avgMobPerf = avgScore(summary.sites.map((s) => s.mobile?.perf));
  const avgDeskPerf = avgScore(summary.sites.map((s) => s.desktop?.perf));
  const avgA11y = avgScore(summary.sites.flatMap((s) => [s.mobile?.a11y, s.desktop?.a11y]));
  const avgSeo = avgScore(summary.sites.flatMap((s) => [s.mobile?.seo, s.desktop?.seo]));

  const rows = summary.sites.map((s) => `
    <tr data-brand="${escapeHtml(s.name)}" data-page="${escapeHtml(s.page ?? '—')}" data-lang="${escapeHtml(s.language)}" data-search="${escapeHtml(`${s.name} ${s.page ?? ''} ${s.language} ${s.url}`.toLowerCase())}">
      <td class="name">${escapeHtml(s.name)}</td>
      <td class="page">${escapeHtml(s.page ?? '—')}</td>
      <td class="lang"><span class="lang-pill">${escapeHtml(s.language)}</span></td>
      <td class="url">${s.urls?.length > 1
        ? `<a href="${escapeHtml(s.url)}" title="${escapeHtml(s.urls.join('\n'))}" target="_blank" rel="noopener">${escapeHtml(s.url)}</a><div class="muted" style="font-size:11px;margin-top:2px;">Average of ${s.urls.length} URLs</div>`
        : `<a href="${escapeHtml(s.url)}" title="${escapeHtml(s.url)}" target="_blank" rel="noopener">${escapeHtml(s.url)}</a>`}</td>
      ${cell(s.mobile, summary.runId, linkBase, reportPathBase)}
      ${cell(s.desktop, summary.runId, linkBase, reportPathBase)}
    </tr>`).join('');

  const failedCount = summary.failures?.length ?? 0;
  const startedAt = new Date(summary.startedAt).toLocaleString();
  const duration = formatDuration(summary.startedAt, summary.finishedAt);

  const brandOptions = brands.map((b) => `<option value="${escapeHtml(b)}">${escapeHtml(b)}</option>`).join('');
  const pageOptions  = pages.map((p) => `<option value="${escapeHtml(p)}">${escapeHtml(p)}</option>`).join('');
  const langOptions  = langs.map((l) => `<option value="${escapeHtml(l)}">${escapeHtml(l.toUpperCase())}</option>`).join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Lighthouse Reports — ${escapeHtml(runLabel(summary))}</title>
<style>${BASE_CSS}</style>
</head>
<body>
  <div class="container">
    <header class="topbar">
      <div class="brand">
        <div class="brand-icon" aria-hidden="true">⚡</div>
        <div>
          <h1>Lighthouse Reports</h1>
          <div class="subtitle">Performance, accessibility, best practices &amp; SEO</div>
        </div>
      </div>
      ${navBar({ active, depth, runCount })}
    </header>

    <div class="meta-bar">
      <span class="run-pill">${escapeHtml(runLabel(summary))}</span>
      <span>Started ${escapeHtml(startedAt)}</span>
      <span>· Duration ${escapeHtml(duration)}</span>
      <span>· ${summary.sites.length} URL${summary.sites.length === 1 ? '' : 's'}</span>
      ${failedCount ? `· <span class="fail">${failedCount} audit(s) failed</span>` : ''}
    </div>

    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">Avg Mobile Perf</div>
        <div class="kpi-value ${scoreClass(avgMobPerf)}">${avgMobPerf ?? '—'}</div>
        <div class="kpi-sub">Mobile Lighthouse score</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Avg Desktop Perf</div>
        <div class="kpi-value ${scoreClass(avgDeskPerf)}">${avgDeskPerf ?? '—'}</div>
        <div class="kpi-sub">Desktop Lighthouse score</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Avg Accessibility</div>
        <div class="kpi-value ${scoreClass(avgA11y)}">${avgA11y ?? '—'}</div>
        <div class="kpi-sub">Mobile &amp; desktop combined</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Avg SEO</div>
        <div class="kpi-value ${scoreClass(avgSeo)}">${avgSeo ?? '—'}</div>
        <div class="kpi-sub">Mobile &amp; desktop combined</div>
      </div>
    </div>

    <div class="toolbar">
      <input type="search" id="searchInput" class="search-input" placeholder="Filter by site, page, or URL…">
      <select id="brandFilter" class="filter-select"><option value="">All brands</option>${brandOptions}</select>
      <select id="pageFilter" class="filter-select"><option value="">All pages</option>${pageOptions}</select>
      <select id="langFilter" class="filter-select"><option value="">All languages</option>${langOptions}</select>
      <span class="row-count" id="rowCount">Showing ${summary.sites.length} of ${summary.sites.length}</span>
    </div>

    <div class="table-card">
      <div class="table-scroll">
        <table>
          <thead>
            <tr>
              <th rowspan="2">Site</th>
              <th rowspan="2">Page</th>
              <th rowspan="2">Lang</th>
              <th rowspan="2">URL</th>
              <th class="group" colspan="5">Mobile</th>
              <th class="group" colspan="5">Desktop</th>
            </tr>
            <tr>
              <th class="group" title="Performance">Perf</th><th class="group" title="Accessibility">Access.</th><th class="group" title="Best Practices">Best Prac.</th><th class="group" title="SEO">SEO</th><th class="group">Report</th>
              <th class="group" title="Performance">Perf</th><th class="group" title="Accessibility">Access.</th><th class="group" title="Best Practices">Best Prac.</th><th class="group" title="SEO">SEO</th><th class="group">Report</th>
            </tr>
          </thead>
          <tbody id="reportBody">${rows}
          </tbody>
        </table>
      </div>
    </div>
  </div>
  <script>
  (() => {
    const searchEl = document.getElementById('searchInput');
    const brandEl = document.getElementById('brandFilter');
    const pageEl = document.getElementById('pageFilter');
    const langEl = document.getElementById('langFilter');
    const countEl = document.getElementById('rowCount');
    const rows = [...document.querySelectorAll('#reportBody tr')];
    function applyFilters() {
      const q = searchEl.value.trim().toLowerCase();
      const b = brandEl.value;
      const p = pageEl.value;
      const l = langEl.value;
      let shown = 0;
      for (const r of rows) {
        const ok = (!b || r.dataset.brand === b)
          && (!p || r.dataset.page === p)
          && (!l || r.dataset.lang === l)
          && (!q || r.dataset.search.includes(q));
        r.style.display = ok ? '' : 'none';
        if (ok) shown++;
      }
      countEl.textContent = 'Showing ' + shown + ' of ' + rows.length;
    }
    searchEl.addEventListener('input', applyFilters);
    brandEl.addEventListener('change', applyFilters);
    pageEl.addEventListener('change', applyFilters);
    langEl.addEventListener('change', applyFilters);
  })();
  </script>
  ${PDF_LINK_SCRIPT}
</body>
</html>
`;
}

function formatDuration(startIso, endIso) {
  const secs = Math.round((new Date(endIso) - new Date(startIso)) / 1000);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return `${mins}m ${rem}s`;
}

function renderHistoryPage(runs) {
  const rows = runs.map(({ runId, summary }, i) => {
    const started = new Date(summary.startedAt).toLocaleString();
    const duration = formatDuration(summary.startedAt, summary.finishedAt);
    const siteCount = summary.sites.length;
    const failedCount = summary.failures?.length ?? 0;
    const latestBadge = i === 0 ? '<span class="latest-tag">latest</span>' : '';
    const failCell = failedCount
      ? `<td class="score"><span class="badge poor">${failedCount} failed</span></td>`
      : `<td class="score"><span class="badge good">OK</span></td>`;
    return `
    <tr>
      <td class="name"><a href="runs/${escapeHtml(runId)}/index.html">${escapeHtml(runLabel(summary))}</a>${latestBadge}</td>
      <td>${escapeHtml(started)}</td>
      <td>${escapeHtml(duration)}</td>
      <td class="metric">${siteCount}</td>
      ${failCell}
    </tr>`;
  }).join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Lighthouse Reports — History</title>
<style>${BASE_CSS}</style>
</head>
<body>
  <div class="container">
    <header class="topbar">
      <div class="brand">
        <div class="brand-icon" aria-hidden="true">⚡</div>
        <div>
          <h1>Run History</h1>
          <div class="subtitle">${runs.length} completed run${runs.length === 1 ? '' : 's'}, newest first</div>
        </div>
      </div>
      ${navBar({ active: 'history', depth: 0, runCount: runs.length })}
    </header>

    <div class="table-card">
      <div class="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Run ID</th>
              <th>Started</th>
              <th>Duration</th>
              <th style="text-align:right">Sites</th>
              <th style="text-align:center">Status</th>
            </tr>
          </thead>
          <tbody>${rows}
          </tbody>
        </table>
      </div>
    </div>
  </div>
  ${PDF_LINK_SCRIPT}
</body>
</html>
`;
}

async function pruneStale(dir, validIds) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  let removed = 0;
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    if (validIds.has(e.name)) continue;
    await rm(join(dir, e.name), { recursive: true, force: true });
    removed++;
  }
  return removed;
}

async function copyRunFolder(runId) {
  const src = join(reportsRoot, runId);
  const dst = join(distReports, runId);
  try {
    await stat(dst);
    return false;
  } catch {}
  await mkdir(dst, { recursive: true });
  const entries = await readdir(src);
  for (const name of entries) {
    if (name.endsWith('.html')) {
      await copyFile(join(src, name), join(dst, name));
    }
  }
  return true;
}

function renderStaticControlPage(sites, runCount) {
  const brands    = [...new Set(sites.map(s => s.name))];
  const pages     = [...new Set(sites.map(s => s.page))];
  const languages = [...new Set(sites.map(s => s.language))];
  const presets   = ['mobile', 'desktop'];
  const inlineData = JSON.stringify({ sites, brands, pages, languages, presets });

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Control · Lighthouse</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; margin: 0; padding: 32px; max-width: 1000px; }
  h1 { margin: 0 0 4px; font-size: 22px; }
  .nav { color: #666; margin-bottom: 24px; font-size: 13px; }
  .nav a { color: #0366d6; text-decoration: none; }
  .nav a:hover { text-decoration: underline; }
  .nav .sep { color: #ccc; margin: 0 8px; }
  .banner { border: 1px solid #f0b850; background: #fff8e1; color: #7a5900; border-radius: 8px; padding: 10px 14px; margin-bottom: 16px; font-size: 13px; }
  .banner code { background: rgba(0,0,0,0.08); padding: 1px 6px; border-radius: 4px; font: 12px ui-monospace, "SF Mono", Consolas, monospace; }
  section.filter { border: 1px solid #e4e4e7; border-radius: 8px; padding: 12px 16px; margin-bottom: 16px; }
  section.filter h3 { margin: 0 0 8px; font-size: 13px; text-transform: uppercase; letter-spacing: 0.04em; color: #555; display: flex; justify-content: space-between; align-items: center; }
  .quicklinks { font-weight: 400; font-size: 12px; text-transform: none; letter-spacing: 0; }
  .quicklinks a { color: #0366d6; text-decoration: none; margin-left: 8px; }
  .quicklinks a:hover { text-decoration: underline; }
  .checkboxes { display: flex; flex-wrap: wrap; gap: 6px 10px; }
  .checkboxes label { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border: 1px solid #d4d4d8; border-radius: 6px; cursor: pointer; user-select: none; font-size: 13px; }
  .checkboxes label.on { background: #eff6ff; border-color: #93c5fd; }
  .checkboxes input { margin: 0; }
  .estimate { display: flex; justify-content: space-between; align-items: baseline; padding: 12px 16px; background: #f6f8fa; border-radius: 8px; margin-bottom: 16px; font-size: 13px; }
  .estimate b { font-size: 15px; }
  .estimate .warn { color: #b26a00; }
  .estimate .bad { color: #c62828; }
  .cmd-row { display: flex; gap: 8px; align-items: stretch; }
  pre#cmd { flex: 1; margin: 0; background: #0e0e10; color: #e6e6e6; border-radius: 8px; padding: 14px 16px; font: 13px/1.5 ui-monospace, "SF Mono", Consolas, monospace; white-space: pre-wrap; word-break: break-word; overflow: auto; }
  button#copy { background: #0366d6; color: #fff; border: 0; border-radius: 6px; padding: 0 18px; font-size: 13px; font-weight: 600; cursor: pointer; }
  button#copy:hover { background: #0357b8; }
  button#copy.ok { background: #0a7c2f; }
  #copyStatus { margin-top: 8px; font-size: 12px; color: #666; min-height: 16px; }
  @media (prefers-color-scheme: dark) {
    body { background: #0e0e10; color: #e6e6e6; }
    .nav, section.filter h3, #copyStatus { color: #999; }
    .nav .sep { color: #444; }
    .nav a, .quicklinks a { color: #6cb6ff; }
    .banner { background: #2a2200; color: #f0d060; border-color: #6a5200; }
    .banner code { background: rgba(255,255,255,0.08); }
    section.filter { border-color: #2a2a2e; }
    .checkboxes label { border-color: #2a2a2e; }
    .checkboxes label.on { background: #17293a; border-color: #2b5c95; }
    .estimate { background: #1a1a1d; }
    .estimate .warn { color: #f0b850; }
    .estimate .bad { color: #ff6b6b; }
    pre#cmd { background: #000; }
  }
</style>
</head>
<body>
  <h1>Plan a Lighthouse scan</h1>
  <div class="nav">
    <b>Control</b>
    <span class="sep">·</span><a href="history.html">All runs (${runCount})</a>
    <span class="sep">·</span><a href="index.html">Latest</a>
  </div>

  <div class="banner">
    Scans run on your machine, not on this deployment. Pick filters below and copy the CLI command, then run it locally. To use the interactive runner, run <code>npm run serve</code> and open <code>http://localhost:5005/control</code>.
  </div>

  <section class="filter">
    <h3>Brands <span class="quicklinks"><a href="#" data-all="brand">All</a><a href="#" data-none="brand">None</a></span></h3>
    <div class="checkboxes" id="brands"></div>
  </section>

  <section class="filter">
    <h3>Pages <span class="quicklinks"><a href="#" data-all="page">All</a><a href="#" data-none="page">None</a></span></h3>
    <div class="checkboxes" id="pages"></div>
  </section>

  <section class="filter">
    <h3>Languages <span class="quicklinks"><a href="#" data-all="lang">All</a><a href="#" data-none="lang">None</a></span></h3>
    <div class="checkboxes" id="languages"></div>
  </section>

  <section class="filter">
    <h3>Presets <span class="quicklinks"><a href="#" data-all="preset">All</a></span></h3>
    <div class="checkboxes" id="presets"></div>
  </section>

  <div class="estimate">
    <div>Selected: <b id="auditCount">—</b> audits &nbsp;<span id="breakdown"></span></div>
    <div>Estimated: <b id="timeEst">—</b></div>
  </div>

  <div class="cmd-row">
    <pre id="cmd">npm run report</pre>
    <button id="copy" type="button">Copy</button>
  </div>
  <div id="copyStatus"></div>

<script>
(() => {
  const AUDIT_SECS = 75;
  const DELAY_SECS = 12;
  const DATA = ${inlineData};
  const { sites, brands, pages, languages, presets } = DATA;

  function makeBoxes(container, values, group) {
    for (const v of values) {
      const id = group + '-' + v;
      const label = document.createElement('label');
      label.innerHTML = '<input type="checkbox" name="' + group + '" value="' + v + '" id="' + id + '" checked><span>' + v + '</span>';
      container.appendChild(label);
    }
  }
  makeBoxes(document.getElementById('brands'),    brands,    'brand');
  makeBoxes(document.getElementById('pages'),     pages,     'page');
  makeBoxes(document.getElementById('languages'), languages, 'lang');
  makeBoxes(document.getElementById('presets'),   presets,   'preset');

  const selectedValues = (group) =>
    [...document.querySelectorAll('input[name="' + group + '"]:checked')].map(el => el.value);

  function buildCommand(b, p, lg, pr) {
    const parts = ['npm', 'run', 'report', '--'];
    if (b.length && b.length !== brands.length) parts.push(...b);
    for (const preset of pr) if (preset === 'mobile' || preset === 'desktop') parts.push('--' + preset);
    if (p.length && p.length !== pages.length) parts.push('--page', p.join(','));
    if (lg.length && lg.length !== languages.length) parts.push('--lang', lg.join(','));
    if (parts.length === 4) return 'npm run report';
    return parts.join(' ');
  }

  function refresh() {
    for (const cb of document.querySelectorAll('.checkboxes input')) {
      cb.closest('label').classList.toggle('on', cb.checked);
    }
    const b = selectedValues('brand');
    const p = selectedValues('page');
    const lg = selectedValues('lang');
    const pr = selectedValues('preset');
    const bSet = new Set(b), pSet = new Set(p), lgSet = new Set(lg);
    const filtered = sites.filter(s => bSet.has(s.name) && pSet.has(s.page) && lgSet.has(s.language));
    const audits = filtered.length * pr.length;
    document.getElementById('auditCount').textContent = audits;
    document.getElementById('breakdown').textContent =
      '(' + b.length + ' brand' + (b.length===1?'':'s') + ' × ' +
      p.length + ' page' + (p.length===1?'':'s') + ' × ' +
      lg.length + ' lang' + (lg.length===1?'':'s') + ' × ' +
      pr.length + ' preset' + (pr.length===1?'':'s') + ')';
    const totalSecs = audits > 0 ? audits * AUDIT_SECS + (audits - 1) * DELAY_SECS : 0;
    document.getElementById('timeEst').textContent =
      audits === 0 ? '—' : totalSecs < 90 ? '~' + Math.round(totalSecs) + 's' : '~' + Math.round(totalSecs / 60) + ' min';
    const est = document.querySelector('.estimate b#timeEst');
    est.className = totalSecs > 15 * 60 ? 'bad' : totalSecs > 5 * 60 ? 'warn' : '';
    document.getElementById('cmd').textContent = buildCommand(b, p, lg, pr);
  }

  document.querySelectorAll('.checkboxes input').forEach(cb => cb.addEventListener('change', refresh));
  document.querySelectorAll('[data-all]').forEach(a => a.addEventListener('click', (e) => {
    e.preventDefault();
    document.querySelectorAll('input[name="' + a.dataset.all + '"]').forEach(cb => cb.checked = true);
    refresh();
  }));
  document.querySelectorAll('[data-none]').forEach(a => a.addEventListener('click', (e) => {
    e.preventDefault();
    document.querySelectorAll('input[name="' + a.dataset.none + '"]').forEach(cb => cb.checked = false);
    refresh();
  }));

  const copyBtn = document.getElementById('copy');
  const copyStatus = document.getElementById('copyStatus');
  copyBtn.addEventListener('click', async () => {
    const text = document.getElementById('cmd').textContent;
    try {
      await navigator.clipboard.writeText(text);
      copyBtn.classList.add('ok');
      copyBtn.textContent = 'Copied';
      copyStatus.textContent = 'Paste this into a terminal in your project folder.';
      setTimeout(() => { copyBtn.classList.remove('ok'); copyBtn.textContent = 'Copy'; }, 1500);
    } catch (e) {
      copyStatus.textContent = 'Copy failed — select the command and copy manually.';
    }
  });

  refresh();
})();
</script>
</body>
</html>
`;
}

async function main() {
  const runs = await findAllCompletedRuns();
  if (runs.length === 0) {
    throw new Error(`No completed runs (with summary.json) found in ${reportsRoot}`);
  }

  await mkdir(distRoot, { recursive: true });
  await mkdir(distReports, { recursive: true });
  await mkdir(distRuns, { recursive: true });

  const validIds = new Set(runs.map((r) => r.runId));
  const prunedReports = await pruneStale(distReports, validIds);
  const prunedRuns = await pruneStale(distRuns, validIds);
  if (prunedReports > 0 || prunedRuns > 0) {
    console.log(`Pruned ${prunedReports} stale report folder(s) and ${prunedRuns} stale per-run dashboard(s)`);
  }

  let copied = 0;
  for (const { runId, summary } of runs) {
    if (await copyRunFolder(runId)) copied++;
    const perRunHtml = renderRunDashboard(summary, {
      linkBase: '../../reports/',
      active: null,
      depth: 2,
      runCount: runs.length,
    });
    const perRunFolder = join(distRuns, runId);
    await mkdir(perRunFolder, { recursive: true });
    await writeFile(join(perRunFolder, 'index.html'), perRunHtml);
  }

  const latest = runs[0];
  const latestHtml = renderRunDashboard(latest.summary, {
    linkBase: 'reports/',
    active: 'latest',
    depth: 0,
    runCount: runs.length,
  });
  await writeFile(join(distRoot, 'index.html'), latestHtml);
  await writeFile(join(distRoot, 'history.html'), renderHistoryPage(runs));

  try {
    const sites = await loadSites(sitesJsonPath);
    await writeFile(join(distRoot, 'control.html'), renderStaticControlPage(sites, runs.length));
    console.log(`Built dist/control.html (${sites.length} site entries)`);
  } catch (e) {
    console.warn(`Skipped dist/control.html — could not load sites.json: ${e.message}`);
  }

  const s = await stat(join(distRoot, 'index.html'));
  console.log(`Built dist/index.html (${s.size} bytes) — latest run ${latest.runId}`);
  console.log(`Built dist/history.html and ${runs.length} per-run dashboard(s) at dist/runs/<runId>/`);
  if (copied > 0) console.log(`Copied raw reports for ${copied} new run(s)`);
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
