'use strict';

const path = require('path');

/**
 * Layout Tester
 * Uses Playwright's screenshot API, viewport resizing, and locators
 * to detect visual/layout issues across breakpoints.
 */

async function testLayout(page, pageInfo, config) {
  const issues = [];
  const screenshots = {};

  // Capture console errors collected by the orchestrator
  for (const err of pageInfo.consoleErrors ?? []) {
    if (/google|facebook|analytics|recaptcha|gtm|goog|doubleclick/i.test(err)) continue;
    issues.push({
      severity: 'warning',
      check: 'consoleError',
      message: `JS console error: ${err.slice(0, 200)}`,
    });
  }

  // Test each viewport
  for (const viewport of config.browser.viewports) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.waitForTimeout(500); // let CSS transitions settle

    // Take a full-page screenshot at this viewport
    const slug = pageInfo.slug || `page-${pageInfo.id}`;
    const screenshotName = `${slug}-${viewport.name.toLowerCase()}.png`;
    const screenshotPath = path.join(config.output.reportsDir, 'screenshots', screenshotName);

    try {
      await page.screenshot({
        path: screenshotPath,
        fullPage: true,
        timeout: 15000,
      });
      screenshots[viewport.name] = screenshotPath;
    } catch (err) {
      issues.push({
        severity: 'warning',
        check: 'screenshot',
        message: `Failed to capture screenshot at ${viewport.name}: ${err.message}`,
      });
    }

    // Horizontal scrollbar detection — more accurate than element-by-element
    const hasHorizontalScroll = await page.evaluate(() => {
      return document.documentElement.scrollWidth > document.documentElement.clientWidth;
    });

    if (hasHorizontalScroll) {
      // Find which elements are overflowing
      const overflowing = await page.evaluate((vw) => {
        const items = [];
        const walk = (el) => {
          const rect = el.getBoundingClientRect();
          if (rect.right > vw + 2 && rect.width > 0) {
            items.push({
              tag: el.tagName,
              id: el.id || null,
              cls: (el.className?.toString() || '').slice(0, 60),
              right: Math.round(rect.right),
              width: Math.round(rect.width),
            });
          }
          // Only walk direct children to avoid duplicates
          for (const child of el.children) walk(child);
        };
        walk(document.body);
        // Return deepest offenders (fewest children that overflow)
        return items.slice(-5);
      }, viewport.width);

      for (const el of overflowing) {
        const selector = el.id ? `#${el.id}` : el.cls ? `.${el.cls.split(' ')[0]}` : el.tag;
        issues.push({
          severity: 'warning',
          check: 'horizontalOverflow',
          message: `Overflows at ${viewport.name} (${viewport.width}px): <${el.tag}> "${selector}" — right edge ${el.right}px (overflow: ${el.right - viewport.width}px)`,
        });
      }
    }

    // Check for text that's clipped or invisible due to overflow:hidden
    const clippedText = await page.evaluate(() => {
      const clipped = [];
      document.querySelectorAll('p, h1, h2, h3, h4, li, span, a, div').forEach((el) => {
        const text = el.innerText?.trim();
        if (!text || text.length < 15) return;
        const style = getComputedStyle(el);
        if (style.overflow === 'hidden' && style.textOverflow !== 'ellipsis') {
          const rect = el.getBoundingClientRect();
          if (el.scrollWidth > rect.width + 5 || el.scrollHeight > rect.height + 5) {
            clipped.push({
              tag: el.tagName,
              text: text.slice(0, 50),
              scrollW: el.scrollWidth,
              visibleW: Math.round(rect.width),
            });
          }
        }
      });
      return clipped.slice(0, 3);
    });

    for (const el of clippedText) {
      issues.push({
        severity: 'warning',
        check: 'clippedText',
        message: `Text clipped by overflow:hidden at ${viewport.name}: <${el.tag}> "${el.text}…" (content ${el.scrollW}px, visible ${el.visibleW}px)`,
      });
    }

    // Check for overlapping clickable elements (buttons/links stacking on each other)
    const overlaps = await page.evaluate(() => {
      const clickables = Array.from(document.querySelectorAll('a, button, [role="button"], input[type="submit"]'));
      const rects = clickables
        .filter((el) => el.offsetParent !== null) // visible only
        .map((el) => ({ rect: el.getBoundingClientRect(), tag: el.tagName, text: el.innerText?.trim().slice(0, 30) || '' }))
        .filter((r) => r.rect.width > 0 && r.rect.height > 0);

      const found = [];
      for (let i = 0; i < rects.length; i++) {
        for (let j = i + 1; j < rects.length; j++) {
          const a = rects[i].rect, b = rects[j].rect;
          if (a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top) {
            const overlapArea = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
                                Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
            const minArea = Math.min(a.width * a.height, b.width * b.height);
            if (overlapArea > minArea * 0.3) { // >30% overlap
              found.push({ a: rects[i], b: rects[j], overlapPct: Math.round(overlapArea / minArea * 100) });
            }
          }
        }
      }
      return found.slice(0, 3);
    });

    for (const o of overlaps) {
      issues.push({
        severity: 'warning',
        check: 'overlappingClickables',
        message: `Overlapping clickable elements at ${viewport.name}: <${o.a.tag}> "${o.a.text}" and <${o.b.tag}> "${o.b.text}" (${o.overlapPct}% overlap)`,
      });
    }
  }

  return {
    check: 'layout',
    passed: issues.filter((i) => i.severity === 'error').length === 0,
    issues,
    details: {
      viewportsTested: config.browser.viewports.map((v) => v.name),
      consoleErrors: (pageInfo.consoleErrors ?? []).length,
      screenshots,
    },
  };
}

module.exports = { testLayout };
