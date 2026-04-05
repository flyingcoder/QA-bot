'use strict';

const { chromium } = require('playwright');
const chalk        = require('chalk');
const ora          = require('ora');
const path         = require('path');
const fs           = require('fs');
const axios        = require('axios');

const { parseDocx }          = require('./docx-parser');
const { savePageQaReport }   = require('./page-qa-reporter');

/**
 * Single-page QA: compares a .docx content spec against a live WordPress page.
 *
 * Checks:
 * 1. Content matching — headings, paragraphs from the .docx exist on the page
 * 2. Comment links — comments in the .docx (e.g. "link to /services/") are applied
 * 3. Link validation — links from comments point to real pages on the site
 * 4. Image checks — no broken images, location name in image filenames if applicable
 * 5. General image health — broken images, missing alt text
 *
 * @param {object} options
 * @param {string} options.pageUrl      - URL of the live page to test
 * @param {string} options.docxPath     - Path to the .docx content file
 * @param {string} options.siteUrl      - Base WordPress site URL (for checking if link targets exist)
 * @param {string} [options.locationName] - If this is a location page, the location name (e.g. "Toronto")
 * @param {boolean} [options.headed]    - Run browser in headed mode
 */
async function runPageQa(options) {
  const { pageUrl, docxPath, siteUrl, locationName, headed } = options;

  console.log(chalk.bold('\n🔍  Single Page QA'));
  console.log(chalk.gray(`    Page: ${pageUrl}`));
  console.log(chalk.gray(`    Content: ${docxPath}`));
  if (locationName) console.log(chalk.gray(`    Location: ${locationName}`));
  console.log('');

  // 1. Parse the .docx file
  let spinner = ora('Parsing .docx content file…').start();
  let docContent;
  try {
    docContent = await parseDocx(docxPath);
    spinner.succeed(`Parsed .docx: ${docContent.sections.length} sections, ${docContent.comments.length} comments, ${docContent.images.length} images`);
  } catch (err) {
    spinner.fail(`Failed to parse .docx: ${err.message}`);
    process.exit(1);
  }

  // 2. Launch browser and load page
  spinner = ora('Loading page…').start();
  const browser = await chromium.launch({ headless: !headed });
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    userAgent: 'WordPress-QA-Bot/1.0 (Playwright)',
  });
  const page = await context.newPage();

  // Capture failed resources
  const failedResources = [];
  page.on('response', (res) => {
    if (res.status() >= 400) {
      failedResources.push({ url: res.url(), status: res.status(), type: res.request().resourceType() });
    }
  });
  page.on('requestfailed', (req) => {
    failedResources.push({ url: req.url(), status: null, type: req.resourceType(), error: req.failure()?.errorText });
  });

  try {
    await page.goto(pageUrl, { waitUntil: 'networkidle', timeout: 30000 });
    spinner.succeed('Page loaded');
  } catch (err) {
    spinner.fail(`Failed to load page: ${err.message}`);
    await browser.close();
    process.exit(1);
  }

  const issues = [];

  // ── Check 1: Content matching ──
  spinner = ora('Checking content…').start();
  const contentIssues = await checkContent(page, docContent);
  issues.push(...contentIssues);
  const contentErrors = contentIssues.filter((i) => i.severity === 'error').length;
  const contentWarnings = contentIssues.filter((i) => i.severity === 'warning').length;
  spinner.succeed(`Content: ${contentErrors} errors, ${contentWarnings} warnings`);

  // ── Check 2: Comment-based link checking ──
  spinner = ora('Checking links from comments…').start();
  const linkIssues = await checkCommentLinks(page, docContent, siteUrl);
  issues.push(...linkIssues);
  const linkErrors = linkIssues.filter((i) => i.severity === 'error').length;
  const linkWarnings = linkIssues.filter((i) => i.severity === 'warning').length;
  spinner.succeed(`Links: ${linkErrors} errors, ${linkWarnings} warnings`);

  // ── Check 3: Images ──
  spinner = ora('Checking images…').start();
  const imageIssues = await checkImages(page, docContent, locationName, failedResources);
  issues.push(...imageIssues);
  const imgErrors = imageIssues.filter((i) => i.severity === 'error').length;
  const imgWarnings = imageIssues.filter((i) => i.severity === 'warning').length;
  spinner.succeed(`Images: ${imgErrors} errors, ${imgWarnings} warnings`);

  // ── Take screenshots ──
  spinner = ora('Capturing screenshots…').start();
  const reportsDir = path.resolve(__dirname, '..', 'reports');
  const screenshotsDir = path.join(reportsDir, 'screenshots');
  fs.mkdirSync(screenshotsDir, { recursive: true });

  const viewports = [
    { name: 'Desktop', width: 1280, height: 800 },
    { name: 'Mobile',  width: 390,  height: 844 },
  ];
  const screenshots = {};
  for (const vp of viewports) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.waitForTimeout(300);
    const slug = new URL(pageUrl).pathname.replace(/\//g, '-').replace(/^-|-$/g, '') || 'home';
    const ssPath = path.join(screenshotsDir, `pageqa-${slug}-${vp.name.toLowerCase()}.png`);
    await page.screenshot({ path: ssPath, fullPage: true, timeout: 15000 }).catch(() => {});
    screenshots[vp.name] = ssPath;
  }
  spinner.succeed('Screenshots captured');

  await browser.close();

  // ── Generate report ──
  const report = savePageQaReport({
    pageUrl,
    docxPath,
    locationName,
    docContent,
    issues,
    screenshots,
  });

  // ── Print summary ──
  const errors   = issues.filter((i) => i.severity === 'error').length;
  const warnings = issues.filter((i) => i.severity === 'warning').length;
  const infos    = issues.filter((i) => i.severity === 'info').length;

  console.log('\n' + chalk.bold('Summary'));
  console.log(`  ${chalk.red('Errors:')}   ${errors}`);
  console.log(`  ${chalk.yellow('Warnings:')} ${warnings}`);
  console.log(`  ${chalk.blue('Info:')}     ${infos}`);
  console.log(`\n  Report: ${chalk.cyan(report)}\n`);

  process.exit(errors > 0 ? 1 : 0);
}

// ──────────────────────────────────────────────────
//  Check 1: Content Matching
// ──────────────────────────────────────────────────
async function checkContent(page, docContent) {
  const issues = [];

  // Get all visible text from the page — use both innerText and textContent for maximum coverage
  const pageText = await page.evaluate(() => {
    const main =
      document.querySelector('main') ||
      document.querySelector('article') ||
      document.querySelector('.entry-content') ||
      document.querySelector('#content') ||
      document.body;
    // Combine innerText (visible) and textContent (all) to catch CSS-hidden text
    return main.innerText + '\n' + main.textContent;
  });

  const pageTextLower = pageText.toLowerCase();

  // Get all headings from the page — use textContent as fallback since some themes
  // use CSS text-transform or hide heading text visually
  const pageHeadings = await page.evaluate(() => {
    return Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6'))
      .map((el) => ({
        text: (el.innerText.trim() || el.textContent.trim()),
        level: parseInt(el.tagName[1], 10),
      }))
      .filter((h) => h.text.length > 0);
  });
  const pageHeadingTexts = pageHeadings.map((h) => h.text.toLowerCase());

  // Check each section heading from the .docx
  for (const section of docContent.sections) {
    const headingLower = section.heading.toLowerCase().trim();
    if (!headingLower) continue;

    // Fuzzy match: check if heading text appears in any page heading
    const headingFound = pageHeadingTexts.some((h) => fuzzyMatch(headingLower, h));

    if (!headingFound) {
      // Also check if it appears anywhere in the page text
      const inBody = fuzzyContains(pageTextLower, headingLower);
      if (inBody) {
        issues.push({
          severity: 'warning',
          category: 'content',
          message: `Heading "${section.heading}" found as text but not as a heading element`,
        });
      } else {
        issues.push({
          severity: 'error',
          category: 'content',
          message: `Heading missing from page: "${section.heading}"`,
        });
      }
    }

    // Check body paragraphs
    for (const para of section.body) {
      if (para.length < 10) continue; // skip very short lines

      const paraLower = para.toLowerCase().trim();

      // Strategy: try multiple matching approaches from strict to loose
      // 1. Full fuzzy match
      if (fuzzyContains(pageTextLower, paraLower)) continue; // found — no issue

      // 2. Try first 80 chars (catches minor trailing differences)
      const snippet80 = normalize(paraLower).slice(0, 80);
      if (snippet80.length >= 20 && normalize(pageTextLower).includes(snippet80)) {
        // Mostly matches — just a minor diff
        continue;
      }

      // 3. Try first 50 chars
      const snippet50 = normalize(paraLower).slice(0, 50);
      if (snippet50.length >= 15 && normalize(pageTextLower).includes(snippet50)) {
        issues.push({
          severity: 'info',
          category: 'content',
          message: `Text partially matches (minor differences): "${para.slice(0, 80)}…"`,
        });
        continue;
      }

      // 4. Try key phrases — split into sentences and check each
      const sentences = para.split(/[.!?]+/).filter((s) => s.trim().length > 20);
      const sentenceMatches = sentences.filter((s) => fuzzyContains(pageTextLower, s.trim()));
      if (sentences.length > 0 && sentenceMatches.length >= sentences.length / 2) {
        issues.push({
          severity: 'info',
          category: 'content',
          message: `Text partially on page (${sentenceMatches.length}/${sentences.length} sentences match): "${para.slice(0, 80)}…"`,
        });
        continue;
      }

      // Not found at all
      issues.push({
        severity: 'error',
        category: 'content',
        message: `Text not found on page: "${para.slice(0, 100)}…"`,
      });
    }
  }

  return issues;
}

// ──────────────────────────────────────────────────
//  Check 2: Comment-Based Link Checking
// ──────────────────────────────────────────────────
async function checkCommentLinks(page, docContent, siteUrl) {
  const issues = [];

  if (docContent.comments.length === 0) {
    issues.push({
      severity: 'info',
      category: 'links',
      message: 'No comments found in the .docx file — skipping link checks',
    });
    return issues;
  }

  // Parse link targets from comments
  const linkDirectives = [];
  for (const comment of docContent.comments) {
    const parsed = parseLinkComment(comment.comment, siteUrl);
    if (parsed) {
      linkDirectives.push({
        anchoredText: comment.anchoredText,
        targetUrl: parsed.url,
        targetPath: parsed.path,
        rawComment: comment.comment,
        author: comment.author,
      });
    }
  }

  if (linkDirectives.length === 0 && docContent.comments.length > 0) {
    issues.push({
      severity: 'info',
      category: 'links',
      message: `Found ${docContent.comments.length} comment(s), but none contain link instructions`,
    });
  }

  // Get all links on the page
  const pageLinks = await page.evaluate(() => {
    return Array.from(document.querySelectorAll('a[href]')).map((a) => ({
      href: a.href,
      text: a.innerText.trim().toLowerCase(),
      html: a.outerHTML.slice(0, 200),
    }));
  });

  // For each link directive, check if it's applied on the page
  for (const directive of linkDirectives) {
    const anchoredLower = directive.anchoredText.toLowerCase().trim();

    // Find links whose text matches the anchored text
    const matchingLinks = pageLinks.filter((l) => {
      return fuzzyMatch(anchoredLower, l.text) || l.text.includes(anchoredLower) || anchoredLower.includes(l.text);
    });

    if (matchingLinks.length === 0) {
      // Text might not even be on the page
      const pageText = await page.evaluate((text) => {
        return document.body.innerText.toLowerCase().includes(text.toLowerCase());
      }, directive.anchoredText);

      if (!pageText) {
        issues.push({
          severity: 'error',
          category: 'links',
          message: `Commented text "${directive.anchoredText}" not found on the page at all`,
          details: { comment: directive.rawComment, targetUrl: directive.targetUrl },
        });
      } else {
        issues.push({
          severity: 'error',
          category: 'links',
          message: `"${directive.anchoredText}" exists as text but is NOT linked (comment says: "${directive.rawComment}")`,
          details: { comment: directive.rawComment, targetUrl: directive.targetUrl },
        });
      }
      continue;
    }

    // Check if any matching link points to the correct target
    const correctLink = matchingLinks.some((l) => {
      try {
        const linkPath = new URL(l.href).pathname.replace(/\/$/, '');
        return linkPath === directive.targetPath.replace(/\/$/, '');
      } catch { return false; }
    });

    if (correctLink) {
      issues.push({
        severity: 'pass',
        category: 'links',
        message: `✔ "${directive.anchoredText}" correctly links to ${directive.targetUrl}`,
        details: { comment: directive.rawComment, targetUrl: directive.targetUrl },
      });
    } else {
      // It's linked but to the wrong URL
      const actualUrls = matchingLinks.map((l) => l.href).join(', ');
      issues.push({
        severity: 'warning',
        category: 'links',
        message: `"${directive.anchoredText}" is linked but to wrong URL. Expected: ${directive.targetUrl}, Found: ${actualUrls}`,
        details: { comment: directive.rawComment, targetUrl: directive.targetUrl, actualUrls },
      });
    }
  }

  // Check if link targets actually exist on the site
  const apiContext = page.context().request;
  for (const directive of linkDirectives) {
    try {
      const response = await apiContext.head(directive.targetUrl, {
        timeout: 10000,
        ignoreHTTPSErrors: true,
      });
      if (response.status() === 404) {
        issues.push({
          severity: 'error',
          category: 'links',
          message: `Link target does not exist (404): ${directive.targetUrl}`,
          details: { comment: directive.rawComment },
        });
      } else if (response.status() >= 400) {
        issues.push({
          severity: 'warning',
          category: 'links',
          message: `Link target returns HTTP ${response.status()}: ${directive.targetUrl}`,
          details: { comment: directive.rawComment },
        });
      }
    } catch (err) {
      issues.push({
        severity: 'warning',
        category: 'links',
        message: `Could not verify link target: ${directive.targetUrl} (${err.message})`,
        details: { comment: directive.rawComment },
      });
    }
  }

  return issues;
}

/**
 * Parse a comment to extract a link target.
 * Handles formats like:
 * - "link to /services/"
 * - "Link: https://example.com/page/"
 * - "/interlock-sealing/"
 * - "https://example.com/page/"
 * - "should link to pressure washing page"
 */
function parseLinkComment(commentText, siteUrl) {
  const text = commentText.trim();
  const base = siteUrl.replace(/\/$/, '');

  // Try to find a URL in the comment
  const urlMatch = text.match(/(https?:\/\/[^\s"'<>]+)/i);
  if (urlMatch) {
    const url = urlMatch[1].replace(/\/$/, '');
    try {
      const parsed = new URL(url);
      return { url: url + '/', path: parsed.pathname };
    } catch { /* not a valid URL */ }
  }

  // Try to find a path like /services/ or /interlock-sealing/
  const pathMatch = text.match(/(\/[\w-]+(?:\/[\w-]+)*\/?)/);
  if (pathMatch) {
    const p = pathMatch[1].replace(/\/$/, '');
    return { url: `${base}${p}/`, path: p };
  }

  // Try to infer a slug from "link to [page name]" style comments
  const linkToMatch = text.match(/link\s+(?:to|this\s+to)\s+(.+)/i);
  if (linkToMatch) {
    const pageName = linkToMatch[1].replace(/\s*page\s*$/i, '').trim();
    const slug = pageName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    if (slug) {
      return { url: `${base}/${slug}/`, path: `/${slug}` };
    }
  }

  return null;
}

// ──────────────────────────────────────────────────
//  Check 3: Images
// ──────────────────────────────────────────────────
async function checkImages(page, docContent, locationName, failedResources) {
  const issues = [];

  // Get all images on the page
  const pageImages = await page.evaluate(() => {
    return Array.from(document.querySelectorAll('img')).map((img) => ({
      src:     img.currentSrc || img.src || '',
      alt:     img.getAttribute('alt'),
      natural: img.naturalWidth,
      complete: img.complete,
      visible: img.offsetParent !== null,
    }));
  });

  // Check for broken images (network-level)
  for (const req of failedResources) {
    if (req.type === 'image' || /\.(jpg|jpeg|png|gif|webp|svg|avif|bmp)(\?|$)/i.test(req.url)) {
      issues.push({
        severity: 'error',
        category: 'images',
        message: `Broken image (HTTP ${req.status || req.error}): ${req.url}`,
      });
    }
  }

  // Check for broken images (DOM-level)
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
    if (img.alt === null) {
      issues.push({
        severity: 'warning',
        category: 'images',
        message: `Image missing alt attribute: ${img.src}`,
      });
    }
  }

  // Location-specific: image filenames should contain the location name
  if (locationName) {
    const locLower = locationName.toLowerCase().replace(/\s+/g, '-');
    const locWords = locationName.toLowerCase().split(/\s+/);

    for (const img of pageImages) {
      if (!img.src || img.src.startsWith('data:') || !img.visible) continue;
      // Skip tiny icons, logos, and tracking pixels
      if (img.src.includes('logo') || img.src.includes('icon') || img.src.includes('1x1')) continue;

      const filename = path.basename(new URL(img.src).pathname).toLowerCase();

      // Check if the filename contains the location name or words
      const hasLocation = filename.includes(locLower) ||
        locWords.every((w) => filename.includes(w));

      if (!hasLocation) {
        issues.push({
          severity: 'warning',
          category: 'images',
          message: `Image filename does not contain location "${locationName}": ${filename}`,
          details: { src: img.src, filename },
        });
      }
    }
  }

  return issues;
}

// ──────────────────────────────────────────────────
//  Helpers
// ──────────────────────────────────────────────────

/**
 * Normalize text for comparison — lowercase, collapse whitespace, strip punctuation.
 */
function normalize(s) {
  return s.toLowerCase()
    .replace(/[\s\u00a0]+/g, ' ')
    .replace(/[''""]/g, "'")
    .replace(/[^\w\s']/g, '')
    .trim();
}

/**
 * Fuzzy string match — normalize whitespace, punctuation, case.
 */
function fuzzyMatch(a, b) {
  return normalize(a) === normalize(b);
}

/**
 * Fuzzy "contains" — checks if needle appears in haystack, with normalization.
 */
function fuzzyContains(haystack, needle) {
  return normalize(haystack).includes(normalize(needle));
}

module.exports = { runPageQa };
