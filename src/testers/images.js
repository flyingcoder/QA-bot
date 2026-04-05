'use strict';

/**
 * Image Tester
 * Uses Playwright's network interception to catch broken images at the HTTP level,
 * plus DOM inspection for alt text and visual rendering.
 */

async function testImages(page, pageInfo, config) {
  const issues = [];
  const failedRequests = pageInfo.failedResources ?? [];

  // 1. Network-level: check for image requests that failed or returned errors
  for (const req of failedRequests) {
    if (/\.(jpg|jpeg|png|gif|webp|svg|avif|ico|bmp)(\?|$)/i.test(req.url) ||
        (req.resourceType === 'image')) {
      issues.push({
        severity: 'error',
        check: 'brokenImage',
        message: `Image failed to load (HTTP ${req.status || 'network error'}): ${req.url}`,
        element: req.url,
      });
    }
  }

  // 2. DOM-level: use Playwright locators to inspect each image
  const imgLocators = page.locator('img');
  const imgCount = await imgLocators.count();

  for (let i = 0; i < imgCount; i++) {
    const img = imgLocators.nth(i);
    const src      = await img.getAttribute('src') ?? '';
    const currentSrc = await img.evaluate((el) => el.currentSrc || el.src || '');
    const alt      = await img.getAttribute('alt');
    const isVisible = await img.isVisible().catch(() => false);

    // Skip tracking pixels and data URIs
    const resolvedSrc = currentSrc || src;
    if (!resolvedSrc || resolvedSrc.startsWith('data:') || resolvedSrc.includes('1x1')) continue;

    // Check naturalWidth via Playwright evaluate — broken images render with 0 naturalWidth
    const natural = await img.evaluate((el) => ({
      width: el.naturalWidth,
      height: el.naturalHeight,
      complete: el.complete,
    }));

    if (natural.complete && natural.width === 0) {
      // Avoid duplicate if already caught at network level
      const alreadyCaught = issues.some((iss) => iss.element === resolvedSrc && iss.check === 'brokenImage');
      if (!alreadyCaught) {
        issues.push({
          severity: 'error',
          check: 'brokenImage',
          message: `Broken image (loaded but 0×0): ${resolvedSrc}`,
          element: resolvedSrc,
        });
      }
    }

    // Check for oversized images (image natural size much larger than displayed)
    if (natural.width > 0 && isVisible) {
      const displayed = await img.boundingBox();
      if (displayed && displayed.width > 0) {
        const ratio = natural.width / displayed.width;
        if (ratio > 3) {
          issues.push({
            severity: 'info',
            check: 'oversizedImage',
            message: `Image is ${ratio.toFixed(1)}x larger than displayed (${natural.width}×${natural.height} → ${Math.round(displayed.width)}×${Math.round(displayed.height)}): ${resolvedSrc}`,
            element: resolvedSrc,
          });
        }
      }
    }

    // Alt attribute checks
    if (alt === null) {
      issues.push({
        severity: 'error',
        check: 'missingAlt',
        message: `Image missing alt attribute: ${resolvedSrc}`,
        element: resolvedSrc,
      });
    } else if (alt.trim() === '' && isVisible) {
      issues.push({
        severity: 'info',
        check: 'emptyAlt',
        message: `Visible image has empty alt (decorative?): ${resolvedSrc}`,
        element: resolvedSrc,
      });
    }
  }

  // 3. Check for background images that failed (CSS backgrounds)
  const brokenBgImages = await page.evaluate(() => {
    const broken = [];
    document.querySelectorAll('*').forEach((el) => {
      const bg = getComputedStyle(el).backgroundImage;
      if (bg && bg !== 'none' && bg.includes('url(')) {
        const match = bg.match(/url\(["']?(.*?)["']?\)/);
        if (match && match[1]) broken.push(match[1]);
      }
    });
    return broken;
  });

  // We've already captured failed network requests — cross-reference CSS bg images
  for (const bgUrl of brokenBgImages) {
    const wasFailed = failedRequests.some((r) => r.url === bgUrl || bgUrl.endsWith(r.url));
    if (wasFailed) {
      issues.push({
        severity: 'error',
        check: 'brokenBgImage',
        message: `CSS background image failed to load: ${bgUrl}`,
        element: bgUrl,
      });
    }
  }

  return {
    check: 'images',
    passed: issues.filter((i) => i.severity === 'error').length === 0,
    issues,
    details: { totalImages: imgCount },
  };
}

module.exports = { testImages };
