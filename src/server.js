'use strict';

const http       = require('http');
const fs         = require('fs');
const path       = require('path');
const os         = require('os');
const { chromium } = require('playwright');

const Busboy = require('busboy');

const config = require('../config');
const { parseDocx } = require('./docx-parser');

const PORT = process.env.PORT || 3000;

// ── Serve the frontend ──
function serveStatic(res, filePath, contentType) {
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(content);
  } catch {
    res.writeHead(404);
    res.end('Not found');
  }
}

// ── Parse multipart/form-data using busboy ──
function parseFormData(req) {
  return new Promise((resolve, reject) => {
    const fields = {};
    const files = {};

    const bb = Busboy({ headers: req.headers });

    bb.on('field', (name, val) => {
      fields[name] = val;
    });

    bb.on('file', (name, stream, info) => {
      const chunks = [];
      stream.on('data', (chunk) => chunks.push(chunk));
      stream.on('end', () => {
        files[name] = { filename: info.filename, data: Buffer.concat(chunks) };
      });
    });

    bb.on('finish', () => resolve({ fields, files }));
    bb.on('error', reject);

    req.pipe(bb);
  });
}

// ── Run QA tests on a single URL ──
async function runQaOnUrl(pageUrl, docxBuffer) {
  const results = {
    url: pageUrl,
    timestamp: new Date().toISOString(),
    issues: [],
    screenshots: {},
    overallStatus: 'pass',
    docContent: null,
  };

  // Parse docx if provided
  let docContent = null;
  let tmpDocxPath = null;
  if (docxBuffer) {
    try {
      tmpDocxPath = path.join(os.tmpdir(), `qa-bot-${Date.now()}.docx`);
      fs.writeFileSync(tmpDocxPath, docxBuffer);
      docContent = await parseDocx(tmpDocxPath);
      results.docContent = {
        sections: docContent.sections.length,
        comments: docContent.comments.length,
        images: docContent.images.length,
        headings: docContent.allHeadings.map((h) => h.text),
      };
    } catch (err) {
      results.issues.push({
        severity: 'error',
        category: 'docx',
        message: `Failed to parse .docx file: ${err.message}`,
      });
    }
  }

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    userAgent: 'WordPress-QA-Bot/1.0 (Playwright)',
    viewport: { width: 1280, height: 800 },
  });
  const page = await context.newPage();

  // Capture failed resources
  const failedResources = [];
  page.on('response', (response) => {
    if (response.status() >= 400) {
      failedResources.push({
        url: response.url(),
        status: response.status(),
        type: response.request().resourceType(),
      });
    }
  });
  page.on('requestfailed', (request) => {
    failedResources.push({
      url: request.url(),
      status: null,
      type: request.resourceType(),
      error: request.failure()?.errorText ?? 'unknown',
    });
  });

  // Capture console errors
  const consoleErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  try {
    const response = await page.goto(pageUrl, {
      waitUntil: 'networkidle',
      timeout: 30000,
    });

    // HTTP status check
    if (response && response.status() >= 400) {
      results.issues.push({
        severity: 'error',
        category: 'http',
        message: `Page returned HTTP ${response.status()}`,
      });
      results.overallStatus = 'fail';
      await browser.close();
      return results;
    }

    await page.waitForLoadState('domcontentloaded');

    // ── Check 1: Content ──
    const contentIssues = await checkContent(page);
    results.issues.push(...contentIssues);

    // ── Check 2: Images ──
    const imageIssues = await checkImages(page, failedResources);
    results.issues.push(...imageIssues);

    // ── Check 3: Links ──
    const linkIssues = await checkLinks(page);
    results.issues.push(...linkIssues);

    // ── Check 4: Layout & Console Errors ──
    const layoutIssues = await checkLayout(page, consoleErrors);
    results.issues.push(...layoutIssues);

    // ── Check 5: Docx Content Matching ──
    if (docContent) {
      const docxIssues = await checkDocxContent(page, docContent);
      results.issues.push(...docxIssues);

      const docxLinkIssues = await checkDocxLinks(page, docContent, new URL(pageUrl).origin);
      results.issues.push(...docxLinkIssues);
    }

    // ── Check 6: Failed Resources ──
    for (const r of failedResources) {
      if (r.type === 'image') continue; // already covered in image checks
      results.issues.push({
        severity: r.status === 404 ? 'warning' : 'info',
        category: 'resources',
        message: `Resource failed (HTTP ${r.status || r.error}): ${r.url} [${r.type}]`,
      });
    }

    // ── Take screenshot ──
    try {
      const screenshotBuffer = await page.screenshot({ fullPage: true, timeout: 15000 });
      results.screenshots.desktop = `data:image/png;base64,${screenshotBuffer.toString('base64')}`;
    } catch { /* skip */ }

    // Determine overall status
    const hasErrors   = results.issues.some((i) => i.severity === 'error');
    const hasWarnings = results.issues.some((i) => i.severity === 'warning');
    results.overallStatus = hasErrors ? 'fail' : hasWarnings ? 'warn' : 'pass';

  } catch (err) {
    results.issues.push({
      severity: 'error',
      category: 'navigation',
      message: `Could not load page: ${err.message}`,
    });
    results.overallStatus = 'fail';
  }

  await browser.close();

  // Cleanup temp docx file
  if (tmpDocxPath) {
    try { fs.unlinkSync(tmpDocxPath); } catch { /* ignore */ }
  }

  return results;
}

// ── Docx content matching ──
async function checkDocxContent(page, docContent) {
  const issues = [];

  const pageText = await page.evaluate(() => {
    const main =
      document.querySelector('main') ||
      document.querySelector('article') ||
      document.querySelector('.entry-content') ||
      document.querySelector('#content') ||
      document.body;
    return main.innerText + '\n' + main.textContent;
  });
  const pageTextLower = pageText.toLowerCase();

  const pageHeadings = await page.evaluate(() => {
    return Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6'))
      .map((el) => (el.innerText.trim() || el.textContent.trim()).toLowerCase())
      .filter((t) => t.length > 0);
  });

  for (const section of docContent.sections) {
    const headingLower = section.heading.toLowerCase().trim();
    if (!headingLower) continue;

    const headingFound = pageHeadings.some((h) => normalize(h) === normalize(headingLower) || h.includes(headingLower) || headingLower.includes(h));

    if (!headingFound) {
      const inBody = normalize(pageTextLower).includes(normalize(headingLower));
      issues.push({
        severity: inBody ? 'warning' : 'error',
        category: 'docx-content',
        message: inBody
          ? `Heading "${section.heading}" found as text but not as a heading element`
          : `Heading missing from page: "${section.heading}"`,
      });
    }

    for (const para of section.body) {
      if (para.length < 10) continue;
      const paraLower = para.toLowerCase().trim();

      if (normalize(pageTextLower).includes(normalize(paraLower))) continue;

      const snippet = normalize(paraLower).slice(0, 80);
      if (snippet.length >= 20 && normalize(pageTextLower).includes(snippet)) continue;

      const snippet50 = normalize(paraLower).slice(0, 50);
      if (snippet50.length >= 15 && normalize(pageTextLower).includes(snippet50)) {
        issues.push({
          severity: 'info',
          category: 'docx-content',
          message: `Text partially matches: "${para.slice(0, 80)}..."`,
        });
        continue;
      }

      issues.push({
        severity: 'error',
        category: 'docx-content',
        message: `Text not found on page: "${para.slice(0, 100)}..."`,
      });
    }
  }

  return issues;
}

// ── Docx comment-based link checking ──
async function checkDocxLinks(page, docContent, siteUrl) {
  const issues = [];
  if (docContent.comments.length === 0) return issues;

  const base = siteUrl.replace(/\/$/, '');

  // Parse link targets from comments
  const linkDirectives = [];
  for (const comment of docContent.comments) {
    const target = parseLinkComment(comment.comment, base);
    if (target) {
      linkDirectives.push({
        anchoredText: comment.anchoredText,
        targetUrl: target.url,
        targetPath: target.path,
        rawComment: comment.comment,
      });
    }
  }

  if (linkDirectives.length === 0) return issues;

  const pageLinks = await page.evaluate(() => {
    return Array.from(document.querySelectorAll('a[href]')).map((a) => ({
      href: a.href,
      text: a.innerText.trim().toLowerCase(),
    }));
  });

  for (const directive of linkDirectives) {
    const anchoredLower = directive.anchoredText.toLowerCase().trim();

    const matchingLinks = pageLinks.filter((l) =>
      normalize(l.text) === normalize(anchoredLower) || l.text.includes(anchoredLower) || anchoredLower.includes(l.text)
    );

    if (matchingLinks.length === 0) {
      const textExists = await page.evaluate((text) => {
        return document.body.innerText.toLowerCase().includes(text.toLowerCase());
      }, directive.anchoredText);

      issues.push({
        severity: 'error',
        category: 'docx-links',
        message: textExists
          ? `"${directive.anchoredText}" exists as text but is NOT linked (comment: "${directive.rawComment}")`
          : `Commented text "${directive.anchoredText}" not found on the page`,
      });
      continue;
    }

    const correctLink = matchingLinks.some((l) => {
      try {
        const linkPath = new URL(l.href).pathname.replace(/\/$/, '');
        return linkPath === directive.targetPath.replace(/\/$/, '');
      } catch { return false; }
    });

    if (correctLink) {
      issues.push({
        severity: 'pass',
        category: 'docx-links',
        message: `"${directive.anchoredText}" correctly links to ${directive.targetUrl}`,
      });
    } else {
      const actualUrls = matchingLinks.map((l) => l.href).join(', ');
      issues.push({
        severity: 'warning',
        category: 'docx-links',
        message: `"${directive.anchoredText}" is linked but to wrong URL. Expected: ${directive.targetUrl}, Found: ${actualUrls}`,
      });
    }
  }

  return issues;
}

function parseLinkComment(commentText, base) {
  const text = commentText.trim();

  const urlMatch = text.match(/(https?:\/\/[^\s"'<>]+)/i);
  if (urlMatch) {
    const url = urlMatch[1].replace(/\/$/, '');
    try {
      const parsed = new URL(url);
      return { url: url + '/', path: parsed.pathname };
    } catch { /* not a valid URL */ }
  }

  const pathMatch = text.match(/(\/[\w-]+(?:\/[\w-]+)*\/?)/);
  if (pathMatch) {
    const p = pathMatch[1].replace(/\/$/, '');
    return { url: `${base}${p}/`, path: p };
  }

  const linkToMatch = text.match(/link\s+(?:to|this\s+to)\s+(.+)/i);
  if (linkToMatch) {
    const pageName = linkToMatch[1].replace(/\s*page\s*$/i, '').trim();
    const slug = pageName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    if (slug) return { url: `${base}/${slug}/`, path: `/${slug}` };
  }

  return null;
}

function normalize(s) {
  return s.toLowerCase()
    .replace(/[\s\u00a0]+/g, ' ')
    .replace(/[''""]/g, "'")
    .replace(/[^\w\s']/g, '')
    .trim();
}

// ── Content checks ──
async function checkContent(page) {
  const issues = [];

  const { text, headings, wordCount } = await page.evaluate(() => {
    const main =
      document.querySelector('main') ||
      document.querySelector('article') ||
      document.querySelector('.entry-content') ||
      document.querySelector('#content') ||
      document.body;

    const text = main.innerText || '';
    const words = text.split(/\s+/).filter((w) => w.length > 0);

    const headings = Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6')).map((el) => ({
      text: el.innerText.trim(),
      level: parseInt(el.tagName[1], 10),
    })).filter((h) => h.text.length > 0);

    return { text, headings, wordCount: words.length };
  });

  // Check minimum word count
  if (wordCount < config.content.minWordCount) {
    issues.push({
      severity: 'warning',
      category: 'content',
      message: `Page has only ${wordCount} words (minimum: ${config.content.minWordCount})`,
    });
  }

  // Check for placeholder text
  for (const pattern of config.content.placeholderPatterns) {
    const regex = pattern instanceof RegExp ? pattern : new RegExp(pattern, 'i');
    const match = text.match(regex);
    if (match) {
      issues.push({
        severity: 'error',
        category: 'content',
        message: `Placeholder text found: "${match[0]}"`,
      });
    }
  }

  // Check for missing H1
  const hasH1 = headings.some((h) => h.level === 1);
  if (!hasH1) {
    issues.push({
      severity: 'warning',
      category: 'content',
      message: 'Page is missing an H1 heading',
    });
  }

  // Check heading hierarchy
  const levels = headings.map((h) => h.level);
  for (let i = 1; i < levels.length; i++) {
    if (levels[i] > levels[i - 1] + 1) {
      issues.push({
        severity: 'warning',
        category: 'content',
        message: `Heading hierarchy skips from H${levels[i - 1]} to H${levels[i]} ("${headings[i].text}")`,
      });
    }
  }

  // Check for empty headings (already filtered, but double-check)
  const emptyHeadings = await page.evaluate(() => {
    return Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6'))
      .filter((el) => !el.innerText.trim() && !el.textContent.trim())
      .map((el) => el.tagName);
  });
  for (const tag of emptyHeadings) {
    issues.push({
      severity: 'warning',
      category: 'content',
      message: `Empty ${tag} element found`,
    });
  }

  return issues;
}

// ── Image checks ──
async function checkImages(page, failedResources) {
  const issues = [];

  const pageImages = await page.evaluate(() => {
    return Array.from(document.querySelectorAll('img')).map((img) => ({
      src: img.currentSrc || img.src || '',
      alt: img.getAttribute('alt'),
      natural: img.naturalWidth,
      complete: img.complete,
    }));
  });

  // Broken images from network
  for (const req of failedResources) {
    if (req.type === 'image' || /\.(jpg|jpeg|png|gif|webp|svg|avif|bmp)(\?|$)/i.test(req.url)) {
      issues.push({
        severity: 'error',
        category: 'images',
        message: `Broken image (HTTP ${req.status || req.error}): ${req.url}`,
      });
    }
  }

  // Broken images from DOM
  for (const img of pageImages) {
    if (!img.src || img.src.startsWith('data:')) continue;
    if (img.complete && img.natural === 0) {
      const alreadyCaught = issues.some((i) => i.message.includes(img.src));
      if (!alreadyCaught) {
        issues.push({
          severity: 'error',
          category: 'images',
          message: `Broken image (0px rendered): ${img.src}`,
        });
      }
    }
  }

  // Missing alt text
  for (const img of pageImages) {
    if (!img.src || img.src.startsWith('data:')) continue;
    if (img.alt === null || img.alt.trim() === '') {
      issues.push({
        severity: 'warning',
        category: 'images',
        message: `Image missing alt text: ${img.src}`,
      });
    }
  }

  return issues;
}

// ── Link checks ──
async function checkLinks(page) {
  const issues = [];

  const links = await page.evaluate(() => {
    return Array.from(document.querySelectorAll('a[href]')).map((a) => ({
      href: a.href,
      text: a.innerText.trim().slice(0, 80),
    }));
  });

  // Check for empty links
  const emptyLinks = links.filter((l) => !l.text && !l.href.includes('#'));
  if (emptyLinks.length > 0) {
    issues.push({
      severity: 'warning',
      category: 'links',
      message: `${emptyLinks.length} link(s) have no visible text`,
    });
  }

  // Check internal links for 404s
  const ignorePatterns = config.links.ignore.map((p) => new RegExp(p));
  const checked = new Set();
  const pageOrigin = new URL(page.url()).origin;

  for (const link of links) {
    if (ignorePatterns.some((re) => re.test(link.href))) continue;

    let url;
    try { url = new URL(link.href); } catch { continue; }

    // Only check internal links (unless config says otherwise)
    if (url.origin !== pageOrigin && !config.links.checkExternal) continue;

    const key = url.origin + url.pathname;
    if (checked.has(key)) continue;
    checked.add(key);

    try {
      const res = await page.context().request.head(link.href, {
        timeout: config.links.timeout,
        ignoreHTTPSErrors: true,
      });
      if (res.status() === 404) {
        issues.push({
          severity: 'error',
          category: 'links',
          message: `Broken link (404): ${link.href}${link.text ? ` — "${link.text}"` : ''}`,
        });
      } else if (res.status() >= 400) {
        issues.push({
          severity: 'warning',
          category: 'links',
          message: `Link returned HTTP ${res.status()}: ${link.href}`,
        });
      }
    } catch (err) {
      issues.push({
        severity: 'info',
        category: 'links',
        message: `Could not verify link: ${link.href} (${err.message})`,
      });
    }
  }

  return issues;
}

// ── Layout & console error checks ──
async function checkLayout(page, consoleErrors) {
  const issues = [];

  // Console errors
  for (const err of consoleErrors) {
    issues.push({
      severity: 'warning',
      category: 'layout',
      message: `Console error: ${err.slice(0, 200)}`,
    });
  }

  // Horizontal overflow
  const overflow = await page.evaluate(() => {
    return document.documentElement.scrollWidth > document.documentElement.clientWidth;
  });
  if (overflow) {
    issues.push({
      severity: 'warning',
      category: 'layout',
      message: 'Page has horizontal overflow (content wider than viewport)',
    });
  }

  // Check for viewport meta tag
  const hasViewportMeta = await page.evaluate(() => {
    return !!document.querySelector('meta[name="viewport"]');
  });
  if (!hasViewportMeta) {
    issues.push({
      severity: 'warning',
      category: 'layout',
      message: 'Missing viewport meta tag',
    });
  }

  return issues;
}

// ── HTTP Server ──
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  // Serve the frontend
  if (url.pathname === '/' && req.method === 'GET') {
    serveStatic(res, path.join(__dirname, 'web', 'index.html'), 'text/html');
    return;
  }

  // API: run QA tests
  if (url.pathname === '/api/test' && req.method === 'POST') {
    try {
      const contentType = req.headers['content-type'] || '';

      let pageUrl = null;
      let docxBuffer = null;

      if (contentType.includes('multipart/form-data')) {
        const { fields, files } = await parseFormData(req);
        pageUrl = fields.url;
        if (files.docx && files.docx.data.length > 0) {
          docxBuffer = files.docx.data;
        }
      } else {
        const chunks = [];
        for await (const chunk of req) { chunks.push(chunk); }
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        pageUrl = parsed.url;
      }

      if (!pageUrl) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'URL is required' }));
        return;
      }

      // Validate URL
      try {
        new URL(pageUrl);
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid URL format' }));
        return;
      }

      const results = await runQaOnUrl(pageUrl, docxBuffer);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(results));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  res.writeHead(404);
  res.end('Not found');
});

server.listen(PORT, () => {
  console.log(`\n🤖  QA Bot Web UI running at http://localhost:${PORT}\n`);
});
