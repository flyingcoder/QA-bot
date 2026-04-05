'use strict';

/**
 * Content Tester
 * Uses Playwright locators and assertions to check page content.
 */

async function testContent(page, pageInfo, config) {
  const issues = [];
  const { placeholderPatterns, minWordCount } = config.content;

  // --- Title tag ---
  const titleTag = await page.title();
  if (!titleTag || titleTag.trim().length === 0) {
    issues.push({ severity: 'error', check: 'title', message: 'Page has no <title> tag' });
  } else if (/404|not found|error|untitled/i.test(titleTag)) {
    issues.push({
      severity: 'error',
      check: 'title',
      message: `Page title suggests an error: "${titleTag}"`,
    });
  }

  // --- H1 headings using Playwright locators ---
  const h1 = page.locator('h1');
  const h1Count = await h1.count();

  if (h1Count === 0) {
    issues.push({ severity: 'warning', check: 'h1', message: 'Page has no H1 heading' });
  } else if (h1Count > 1) {
    const h1Texts = [];
    for (let i = 0; i < h1Count; i++) {
      h1Texts.push(await h1.nth(i).innerText().catch(() => ''));
    }
    issues.push({
      severity: 'warning',
      check: 'h1',
      message: `Page has ${h1Count} H1 headings (should have 1): ${h1Texts.map(t => `"${t.trim().slice(0, 40)}"`).join(', ')}`,
    });
  }

  // --- Heading hierarchy (H1 → H2 → H3, no skips) ---
  const headingLevels = await page.evaluate(() => {
    return Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6'))
      .filter((el) => el.offsetParent !== null) // visible only
      .map((el) => parseInt(el.tagName[1], 10));
  });

  for (let i = 1; i < headingLevels.length; i++) {
    const jump = headingLevels[i] - headingLevels[i - 1];
    if (jump > 1) {
      issues.push({
        severity: 'info',
        check: 'headingHierarchy',
        message: `Heading level skipped: H${headingLevels[i - 1]} → H${headingLevels[i]} (missing H${headingLevels[i - 1] + 1})`,
      });
      break; // Only report first skip
    }
  }

  // --- Body text — use locators to find main content area ---
  const contentArea = page.locator('main, article, .entry-content, #content').first();
  const hasContentArea = await contentArea.count() > 0;

  const bodyText = hasContentArea
    ? await contentArea.innerText().catch(() => '')
    : await page.locator('body').innerText();

  const wordCount = bodyText.trim().split(/\s+/).filter(Boolean).length;
  if (wordCount < minWordCount) {
    issues.push({
      severity: 'warning',
      check: 'wordCount',
      message: `Page has only ${wordCount} words (minimum: ${minWordCount})`,
    });
  }

  // --- Placeholder/lorem text ---
  for (const pattern of placeholderPatterns) {
    const match = bodyText.match(pattern);
    if (match) {
      issues.push({
        severity: 'error',
        check: 'placeholderText',
        message: `Placeholder text detected: "${match[0].slice(0, 60)}" (pattern: ${pattern})`,
      });
    }
  }

  // --- Empty visible sections (Playwright visibility check) ---
  const sections = page.locator('section');
  const sectionCount = await sections.count();

  for (let i = 0; i < sectionCount; i++) {
    const section = sections.nth(i);
    const isVisible = await section.isVisible().catch(() => false);
    if (!isVisible) continue;

    const text = await section.innerText().catch(() => '');
    const hasImages = await section.locator('img').count() > 0;
    const hasVideos = await section.locator('video, iframe').count() > 0;

    if (text.trim().length < 5 && !hasImages && !hasVideos) {
      const sectionId = await section.getAttribute('id') ?? '';
      const sectionClass = await section.getAttribute('class') ?? '';
      issues.push({
        severity: 'warning',
        check: 'emptySection',
        message: `Visible section appears empty: <section${sectionId ? ` id="${sectionId}"` : ''}${sectionClass ? ` class="${sectionClass.slice(0, 40)}"` : ''}>`,
      });
    }
  }

  // --- Meta description ---
  const metaDesc = await page.locator('meta[name="description"]').getAttribute('content').catch(() => null);
  if (!metaDesc || metaDesc.trim().length === 0) {
    issues.push({ severity: 'warning', check: 'metaDescription', message: 'Page is missing a meta description' });
  } else if (metaDesc.length > 160) {
    issues.push({
      severity: 'info',
      check: 'metaDescription',
      message: `Meta description is ${metaDesc.length} characters (recommended: ≤160)`,
    });
  }

  // --- Open Graph tags ---
  const ogTitle = await page.locator('meta[property="og:title"]').getAttribute('content').catch(() => null);
  const ogImage = await page.locator('meta[property="og:image"]').getAttribute('content').catch(() => null);
  if (!ogTitle) {
    issues.push({ severity: 'info', check: 'ogTitle', message: 'Missing Open Graph og:title tag' });
  }
  if (!ogImage) {
    issues.push({ severity: 'info', check: 'ogImage', message: 'Missing Open Graph og:image tag' });
  }

  return {
    check: 'content',
    passed: issues.filter((i) => i.severity === 'error').length === 0,
    issues,
    details: { titleTag, h1Count, wordCount, metaDesc: metaDesc ?? '' },
  };
}

module.exports = { testContent };
