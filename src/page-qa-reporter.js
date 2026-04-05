'use strict';

const fs   = require('fs');
const path = require('path');

function savePageQaReport({ pageUrl, docxPath, locationName, docContent, issues, screenshots }) {
  const reportsDir = path.resolve(__dirname, '..', 'reports');
  fs.mkdirSync(reportsDir, { recursive: true });

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const htmlPath  = path.join(reportsDir, `page-qa-${timestamp}.html`);

  const errors   = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');
  const infos    = issues.filter((i) => i.severity === 'info');
  const passed   = issues.filter((i) => i.severity === 'pass');

  // Group issues by category
  const categories = {};
  for (const issue of issues) {
    const cat = issue.category || 'general';
    if (!categories[cat]) categories[cat] = [];
    categories[cat].push(issue);
  }

  // Build issue rows
  const categoryHtml = Object.entries(categories).map(([cat, items]) => {
    const catLabel = { content: 'Content Match', links: 'Link Checks', images: 'Image Checks' }[cat] || cat;
    const catIcon  = { content: '📝', links: '🔗', images: '🖼️' }[cat] || '📋';

    const rows = items.map((issue) => {
      const colors = {
        error: '#e74c3c', warning: '#f39c12', info: '#3498db', pass: '#27ae60',
      };
      const color = colors[issue.severity] || '#888';
      const label = issue.severity === 'pass' ? 'PASS' : issue.severity.toUpperCase();

      let detailHtml = '';
      if (issue.details) {
        const parts = [];
        if (issue.details.comment)   parts.push(`<span style="color:#888">Comment: "${esc(issue.details.comment)}"</span>`);
        if (issue.details.targetUrl) parts.push(`<span style="color:#888">Target: <a href="${esc(issue.details.targetUrl)}" target="_blank" style="color:#2980b9">${esc(issue.details.targetUrl)}</a></span>`);
        if (issue.details.filename)  parts.push(`<span style="color:#888">File: ${esc(issue.details.filename)}</span>`);
        if (parts.length > 0) {
          detailHtml = `<div style="font-size:0.78em;margin-top:3px">${parts.join(' · ')}</div>`;
        }
      }

      return `<div style="display:flex;gap:10px;padding:8px 0;border-bottom:1px solid #f0f0f0;align-items:flex-start">
        <span style="color:${color};font-weight:700;text-transform:uppercase;min-width:55px;font-size:0.78em;padding-top:2px">${label}</span>
        <div style="flex:1">
          <div style="font-size:0.85em;color:#333">${esc(issue.message)}</div>
          ${detailHtml}
        </div>
      </div>`;
    }).join('');

    return `<div class="category-card">
      <div class="cat-header">${catIcon} ${esc(catLabel)}</div>
      ${rows}
    </div>`;
  }).join('');

  // Screenshots
  let screenshotHtml = '';
  const ssEntries = Object.entries(screenshots || {});
  if (ssEntries.length > 0) {
    const thumbs = ssEntries.map(([name, filepath]) => {
      try {
        if (fs.existsSync(filepath)) {
          const buf = fs.readFileSync(filepath);
          const dataUri = `data:image/png;base64,${buf.toString('base64')}`;
          return `<div style="text-align:center">
            <div style="font-size:0.78em;color:#888;margin-bottom:4px">${esc(name)}</div>
            <img src="${dataUri}" alt="${esc(name)} screenshot" style="max-width:400px;border:1px solid #ddd;border-radius:6px;cursor:pointer" onclick="this.style.maxWidth=this.style.maxWidth==='400px'?'100%':'400px'">
          </div>`;
        }
      } catch { /* skip */ }
      return '';
    }).join('');

    screenshotHtml = `<div class="category-card">
      <div class="cat-header">📸 Screenshots</div>
      <div style="display:flex;gap:20px;flex-wrap:wrap;padding:12px 0">${thumbs}</div>
    </div>`;
  }

  // Docx content summary
  const docSummary = `<div class="category-card">
    <div class="cat-header">📄 .docx Content Summary</div>
    <div style="padding:8px 0;font-size:0.85em;color:#555">
      <div><strong>Sections:</strong> ${docContent.sections.length}</div>
      <div><strong>Headings:</strong> ${docContent.allHeadings.map((h) => `"${esc(h.text)}"`).join(', ') || 'None'}</div>
      <div><strong>Comments:</strong> ${docContent.comments.length}</div>
      <div><strong>Images in doc:</strong> ${docContent.images.length}</div>
      ${docContent.comments.length > 0 ? `<details style="margin-top:8px">
        <summary style="cursor:pointer;color:#2980b9;font-weight:600">View all comments</summary>
        <div style="margin-top:6px">
          ${docContent.comments.map((c) => `<div style="padding:4px 0;border-bottom:1px solid #f5f5f5">
            <span style="color:#e74c3c;font-weight:600">"${esc(c.anchoredText)}"</span>
            → <span style="color:#555">${esc(c.comment)}</span>
            ${c.author ? `<span style="color:#aaa;font-size:0.8em"> — ${esc(c.author)}</span>` : ''}
          </div>`).join('')}
        </div>
      </details>` : ''}
    </div>
  </div>`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Page QA Report — ${esc(pageUrl)}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #f0f2f5; color: #2c3e50; }
  header { background: linear-gradient(135deg, #1a5276, #2980b9); color: #fff; padding: 28px 32px; }
  header h1 { font-size: 1.4em; margin-bottom: 4px; }
  header p { font-size: 0.82em; opacity: 0.7; }
  .summary { display: flex; gap: 14px; padding: 20px 32px; flex-wrap: wrap; }
  .card { background: #fff; border-radius: 10px; padding: 18px 20px; flex: 1; min-width: 100px; box-shadow: 0 2px 8px rgba(0,0,0,.06); text-align: center; }
  .card .num { font-size: 2em; font-weight: 700; }
  .card .label { font-size: 0.75em; color: #888; margin-top: 3px; text-transform: uppercase; letter-spacing: .04em; }
  .pass-c { color: #27ae60; } .fail-c { color: #e74c3c; } .warn-c { color: #f39c12; } .info-c { color: #3498db; }
  main { padding: 0 32px 40px; }
  .category-card { background: #fff; border-radius: 10px; margin-bottom: 12px; padding: 18px 20px; box-shadow: 0 1px 4px rgba(0,0,0,.06); }
  .cat-header { font-weight: 700; font-size: 0.95em; color: #2c3e50; margin-bottom: 10px; padding-bottom: 8px; border-bottom: 2px solid #ecf0f1; }
  details summary { list-style: none; cursor: pointer; }
  details summary::-webkit-details-marker { display: none; }
</style>
</head>
<body>
<header>
  <h1>Single Page QA Report</h1>
  <p>${esc(pageUrl)} — ${new Date().toLocaleString()}${locationName ? ` — Location: ${esc(locationName)}` : ''}</p>
</header>

<div class="summary">
  <div class="card"><div class="num pass-c">${passed.length}</div><div class="label">Passed</div></div>
  <div class="card"><div class="num fail-c">${errors.length}</div><div class="label">Errors</div></div>
  <div class="card"><div class="num warn-c">${warnings.length}</div><div class="label">Warnings</div></div>
  <div class="card"><div class="num info-c">${infos.length}</div><div class="label">Info</div></div>
</div>

<main>
  ${docSummary}
  ${categoryHtml}
  ${screenshotHtml}
</main>
</body>
</html>`;

  fs.writeFileSync(htmlPath, html, 'utf8');
  return htmlPath;
}

function esc(str) {
  return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

module.exports = { savePageQaReport };
