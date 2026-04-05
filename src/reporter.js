'use strict';

const fs   = require('fs');
const path = require('path');

/**
 * Saves the QA results to an HTML report (with embedded screenshots) and optionally JSON.
 */
function saveReport(results, outputDir, config) {
  fs.mkdirSync(outputDir, { recursive: true });

  const timestamp  = new Date().toISOString().replace(/[:.]/g, '-');
  const htmlPath   = path.join(outputDir, `qa-report-${timestamp}.html`);
  const jsonPath   = path.join(outputDir, `qa-report-${timestamp}.json`);

  const totalPages        = results.length;
  const pagesWithErrors   = results.filter((r) => r.overallStatus === 'fail').length;
  const pagesWithWarnings = results.filter((r) => r.overallStatus === 'warn').length;
  const pagesPassed       = results.filter((r) => r.overallStatus === 'pass').length;

  // Count total issues by severity
  const allIssuesFlat = results.flatMap((r) => r.checks.flatMap((c) => c.issues ?? []));
  const totalErrors   = allIssuesFlat.filter((i) => i.severity === 'error').length;
  const totalWarnings = allIssuesFlat.filter((i) => i.severity === 'warning').length;

  if (config.output.jsonReport) {
    fs.writeFileSync(jsonPath, JSON.stringify({
      meta: { site: config.siteUrl, generatedAt: new Date().toISOString() },
      results,
    }, null, 2));
  }

  const html = buildHtml({
    results, totalPages, pagesWithErrors, pagesWithWarnings, pagesPassed,
    totalErrors, totalWarnings, config, outputDir,
  });
  fs.writeFileSync(htmlPath, html, 'utf8');

  return htmlPath;
}

/**
 * Embeds a screenshot as a base64 data URI if the file exists.
 */
function embedScreenshot(screenshotPath) {
  try {
    if (fs.existsSync(screenshotPath)) {
      const buf = fs.readFileSync(screenshotPath);
      return `data:image/png;base64,${buf.toString('base64')}`;
    }
  } catch { /* ignore */ }
  return null;
}

function buildHtml({ results, totalPages, pagesWithErrors, pagesWithWarnings, pagesPassed, totalErrors, totalWarnings, config, outputDir }) {
  const pageCards = results.map((r, idx) => {
    const statusColor = r.overallStatus === 'fail' ? '#e74c3c' : r.overallStatus === 'warn' ? '#f39c12' : '#27ae60';
    const statusLabel = r.overallStatus === 'fail' ? 'FAIL' : r.overallStatus === 'warn' ? 'WARN' : 'PASS';

    const allIssues = r.checks.flatMap((c) => c.issues ?? []);
    const errors    = allIssues.filter((i) => i.severity === 'error');
    const warnings  = allIssues.filter((i) => i.severity === 'warning');
    const infos     = allIssues.filter((i) => i.severity === 'info');

    // Group issues by check category
    const byCheck = {};
    for (const issue of allIssues) {
      if (!byCheck[issue.check]) byCheck[issue.check] = [];
      byCheck[issue.check].push(issue);
    }

    const issueGroupsHtml = Object.entries(byCheck).map(([check, issues]) => {
      const rows = issues.map((issue) => {
        const color = issue.severity === 'error' ? '#e74c3c' : issue.severity === 'warning' ? '#f39c12' : '#3498db';

        // Special rendering for cross-location link audit
        if (issue.check === 'crossLocation' && issue.details) {
          const d = issue.details;
          const icon = d.locationType === 'location-to-location' ? '📍' : '🏢';
          const label = d.locationType === 'location-to-location'
            ? `Missing cross-link to <a href="${escHtml(d.targetUrl)}" target="_blank" style="color:#2980b9">${escHtml(d.missingLocation)}</a> location`
            : `No links to any location page`;

          const locationList = (d.missingLocations || []).map((loc) =>
            `<a href="${escHtml(loc.url)}" target="_blank" style="color:#2980b9;font-size:0.8em;margin-right:8px">${escHtml(loc.title)}</a>`
          ).join('');

          return `<div style="padding:6px 0;border-bottom:1px solid #f0f0f0">
            <div style="display:flex;gap:8px;align-items:center">
              <span style="color:${color};font-weight:600;text-transform:uppercase;min-width:60px;font-size:0.78em">${issue.severity}</span>
              <span style="font-size:0.82em;font-weight:600;color:#444">${icon} ${label}</span>
            </div>
            ${locationList ? `<div style="margin-top:4px;padding:4px 0">${locationList}</div>` : ''}
          </div>`;
        }

        // Special rendering for interlinking suggestions
        if (issue.check === 'interlinking' && issue.details) {
          const d = issue.details;
          const mentionHtml = (d.mentions || []).map((m) =>
            `<div style="background:#f8f9fa;padding:6px 10px;border-radius:4px;margin:4px 0;font-size:0.8em">
              <span style="color:#e74c3c;font-weight:600">"${escHtml(m.text)}"</span> in &lt;${escHtml(m.tag)}&gt;
              <div style="color:#888;font-size:0.9em;margin-top:2px">"…${escHtml(m.context)}…"</div>
            </div>`
          ).join('');

          const linkLabel = d.alreadyLinked
            ? `<span style="color:#27ae60;font-size:0.78em">✔ Page is linked elsewhere</span>`
            : `<span style="color:#e67e22;font-size:0.78em">✖ No link to this page found</span>`;

          return `<div style="padding:6px 0;border-bottom:1px solid #f0f0f0">
            <div style="display:flex;gap:8px;align-items:center">
              <span style="color:${color};font-weight:600;text-transform:uppercase;min-width:60px;font-size:0.78em">${issue.severity}</span>
              <span style="font-size:0.82em;font-weight:600;color:#444">
                Link to <a href="${escHtml(d.targetUrl)}" target="_blank" style="color:#2980b9">${escHtml(d.target)}</a>
              </span>
              ${linkLabel}
            </div>
            ${mentionHtml}
          </div>`;
        }

        return `<div style="display:flex;gap:8px;padding:4px 0;border-bottom:1px solid #f5f5f5">
          <span style="color:${color};font-weight:600;text-transform:uppercase;min-width:60px;font-size:0.78em">${issue.severity}</span>
          <span style="font-size:0.82em;color:#444">${escHtml(issue.message)}</span>
        </div>`;
      }).join('');

      const checkLabel = check === 'interlinking' ? '🔗 Interlinking Suggestions'
        : check === 'crossLocation' ? '📍 Cross-Location Links'
        : escHtml(check);
      return `<div style="margin-bottom:8px">
        <div style="font-weight:600;font-size:0.82em;color:#7f8c8d;text-transform:uppercase;letter-spacing:.03em;margin-bottom:4px">${checkLabel}</div>
        ${rows}
      </div>`;
    }).join('');

    // Build screenshots section
    const screenshots = r.screenshots ?? {};
    let screenshotsHtml = '';
    const screenshotEntries = Object.entries(screenshots);
    if (screenshotEntries.length > 0) {
      const thumbs = screenshotEntries.map(([viewport, filepath]) => {
        const dataUri = embedScreenshot(filepath);
        if (!dataUri) return '';
        return `<div style="text-align:center">
          <div style="font-size:0.75em;color:#888;margin-bottom:4px">${escHtml(viewport)}</div>
          <img src="${dataUri}" alt="Screenshot at ${escHtml(viewport)}" style="max-width:280px;border:1px solid #ddd;border-radius:4px;cursor:pointer" onclick="this.style.maxWidth=this.style.maxWidth==='280px'?'100%':'280px'">
        </div>`;
      }).join('');

      screenshotsHtml = `<details style="margin-top:10px">
        <summary style="cursor:pointer;font-size:0.82em;color:#2980b9;font-weight:600">Screenshots (${screenshotEntries.length} viewports)</summary>
        <div style="display:flex;gap:16px;flex-wrap:wrap;margin-top:8px;padding:8px;background:#fafafa;border-radius:6px">
          ${thumbs}
        </div>
      </details>`;
    }

    // Trace link
    const traceHtml = r.tracePath
      ? `<div style="margin-top:6px;font-size:0.78em;color:#888">Trace: <code style="background:#f0f0f0;padding:2px 6px;border-radius:3px">npx playwright show-trace "${escHtml(path.basename(r.tracePath))}"</code></div>`
      : '';

    return `<div class="page-card ${r.overallStatus}" id="page-${idx}">
      <div class="page-header">
        <div>
          <a href="${escHtml(r.url)}" target="_blank" rel="noopener" class="page-title">${escHtml(r.title)}</a>
          <div class="page-url">${escHtml(r.url)}</div>
        </div>
        <span class="badge" style="background:${statusColor}">${statusLabel}</span>
      </div>
      <div class="page-body">
        <div class="issue-summary">
          <span class="issue-count error-count">${errors.length} errors</span>
          <span class="issue-count warn-count">${warnings.length} warnings</span>
          <span class="issue-count info-count">${infos.length} info</span>
        </div>
        ${allIssues.length > 0 ? `<details>
          <summary style="cursor:pointer;font-size:0.85em;color:#555;margin:8px 0">Show ${allIssues.length} issue(s)</summary>
          <div style="padding:8px 0">${issueGroupsHtml}</div>
        </details>` : '<div style="color:#27ae60;font-size:0.85em;padding:8px 0">No issues found</div>'}
        ${screenshotsHtml}
        ${traceHtml}
      </div>
    </div>`;
  }).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>WordPress QA Report — ${escHtml(config.siteUrl)}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #f0f2f5; color: #2c3e50; }

  header { background: linear-gradient(135deg, #2c3e50, #34495e); color: #fff; padding: 28px 32px; }
  header h1 { font-size: 1.5em; margin-bottom: 4px; }
  header p { font-size: 0.85em; opacity: 0.7; }

  .summary { display: flex; gap: 16px; padding: 24px 32px; flex-wrap: wrap; }
  .card { background: #fff; border-radius: 10px; padding: 20px 24px; flex: 1; min-width: 120px; box-shadow: 0 2px 8px rgba(0,0,0,.06); text-align: center; }
  .card .num { font-size: 2.2em; font-weight: 700; }
  .card .label { font-size: 0.78em; color: #888; margin-top: 4px; text-transform: uppercase; letter-spacing: .04em; }
  .pass-c  { color: #27ae60; }
  .fail-c  { color: #e74c3c; }
  .warn-c  { color: #f39c12; }
  .total-c { color: #2980b9; }

  .filters { padding: 0 32px 8px; display: flex; gap: 8px; }
  .filter-btn { padding: 6px 14px; border: 1px solid #ddd; border-radius: 16px; background: #fff; cursor: pointer; font-size: 0.82em; transition: all .15s; }
  .filter-btn:hover, .filter-btn.active { background: #2980b9; color: #fff; border-color: #2980b9; }

  main { padding: 0 32px 40px; }

  .page-card { background: #fff; border-radius: 10px; margin-bottom: 12px; box-shadow: 0 1px 4px rgba(0,0,0,.06); overflow: hidden; border-left: 4px solid #27ae60; }
  .page-card.fail { border-left-color: #e74c3c; }
  .page-card.warn { border-left-color: #f39c12; }

  .page-header { display: flex; justify-content: space-between; align-items: center; padding: 14px 18px; }
  .page-title { color: #2980b9; text-decoration: none; font-weight: 600; font-size: 0.95em; }
  .page-title:hover { text-decoration: underline; }
  .page-url { font-size: 0.75em; color: #aaa; margin-top: 2px; }
  .badge { color: #fff; padding: 4px 14px; border-radius: 14px; font-size: 0.78em; font-weight: 700; letter-spacing: .03em; }

  .page-body { padding: 0 18px 14px; }

  .issue-summary { display: flex; gap: 12px; }
  .issue-count { font-size: 0.78em; font-weight: 600; }
  .error-count { color: #e74c3c; }
  .warn-count  { color: #f39c12; }
  .info-count  { color: #3498db; }

  details summary { list-style: none; }
  details summary::-webkit-details-marker { display: none; }

  code { font-family: "SF Mono", "Fira Code", monospace; font-size: 0.85em; }
</style>
</head>
<body>
<header>
  <h1>WordPress QA Report</h1>
  <p>${escHtml(config.siteUrl)} &mdash; ${new Date().toLocaleString()} &mdash; Powered by Playwright</p>
</header>

<div class="summary">
  <div class="card"><div class="num total-c">${totalPages}</div><div class="label">Pages</div></div>
  <div class="card"><div class="num pass-c">${pagesPassed}</div><div class="label">Passed</div></div>
  <div class="card"><div class="num warn-c">${pagesWithWarnings}</div><div class="label">Warnings</div></div>
  <div class="card"><div class="num fail-c">${pagesWithErrors}</div><div class="label">Failed</div></div>
  <div class="card"><div class="num fail-c">${totalErrors}</div><div class="label">Total Errors</div></div>
  <div class="card"><div class="num warn-c">${totalWarnings}</div><div class="label">Total Warnings</div></div>
</div>

<div class="filters">
  <button class="filter-btn active" onclick="filterPages('all')">All</button>
  <button class="filter-btn" onclick="filterPages('fail')">Failed</button>
  <button class="filter-btn" onclick="filterPages('warn')">Warnings</button>
  <button class="filter-btn" onclick="filterPages('pass')">Passed</button>
</div>

<main>
  ${pageCards}
</main>

<script>
function filterPages(status) {
  document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
  event.target.classList.add('active');
  document.querySelectorAll('.page-card').forEach(card => {
    if (status === 'all') { card.style.display = ''; return; }
    card.style.display = card.classList.contains(status) ? '' : 'none';
  });
}
</script>
</body>
</html>`;
}

function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

module.exports = { saveReport };
