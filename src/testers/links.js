'use strict';

/**
 * Link Tester
 * Uses Playwright's built-in APIRequestContext instead of axios.
 * This shares cookies/auth state with the browser context.
 */

async function testLinks(page, pageInfo, config) {
  const issues = [];
  const { checkExternal, timeout, ignore } = config.links;
  const ignorePatterns = ignore.map((p) => new RegExp(p));

  // Use Playwright locators to collect all links
  const linkLocators = page.locator('a[href]');
  const linkCount = await linkLocators.count();

  const siteOrigin = new URL(pageInfo.url).origin;
  const seen = new Set();
  const checks = [];

  for (let i = 0; i < linkCount; i++) {
    const link = linkLocators.nth(i);
    const href = await link.getAttribute('href');
    if (!href) continue;

    // Resolve relative URLs
    let absoluteUrl;
    try {
      absoluteUrl = new URL(href, pageInfo.url).href;
    } catch {
      issues.push({
        severity: 'warning',
        check: 'malformedUrl',
        message: `Malformed URL: "${href}"`,
        element: href,
      });
      continue;
    }

    if (seen.has(absoluteUrl)) continue;
    seen.add(absoluteUrl);

    // Skip ignored patterns
    if (ignorePatterns.some((re) => re.test(absoluteUrl) || re.test(href))) continue;

    // Skip external links if not configured
    try {
      const origin = new URL(absoluteUrl).origin;
      if (!checkExternal && origin !== siteOrigin) continue;
    } catch {
      continue;
    }

    // Get visible link text for context
    const text = await link.innerText().catch(() => '');

    checks.push({ href: absoluteUrl, text: text.trim().slice(0, 80) });
  }

  // Check links in parallel batches using Playwright's request API
  const apiContext = page.context().request;
  const BATCH = 10;

  for (let i = 0; i < checks.length; i += BATCH) {
    const batch = checks.slice(i, i + BATCH);
    const results = await Promise.allSettled(
      batch.map(async ({ href }) => {
        try {
          // Use Playwright's built-in fetch — shares browser context cookies
          const response = await apiContext.head(href, {
            timeout,
            ignoreHTTPSErrors: true,
            maxRedirects: 5,
          });
          return { status: response.status(), url: href };
        } catch {
          // Some servers reject HEAD — retry with GET
          try {
            const response = await apiContext.get(href, {
              timeout,
              ignoreHTTPSErrors: true,
              maxRedirects: 5,
            });
            await response.dispose();
            return { status: response.status(), url: href };
          } catch (err) {
            throw err;
          }
        }
      })
    );

    results.forEach((result, idx) => {
      const { href, text } = batch[idx];

      if (result.status === 'rejected') {
        issues.push({
          severity: 'error',
          check: 'linkUnreachable',
          message: `Link unreachable (network error): ${href}`,
          element: href,
          linkText: text,
        });
        return;
      }

      const { status } = result.value;
      if (status === 404) {
        issues.push({
          severity: 'error',
          check: 'link404',
          message: `Link returns 404: ${href}`,
          element: href,
          linkText: text,
        });
      } else if (status >= 400) {
        issues.push({
          severity: 'warning',
          check: 'linkError',
          message: `Link returns HTTP ${status}: ${href}`,
          element: href,
          linkText: text,
        });
      }
    });
  }

  return {
    check: 'links',
    passed: issues.filter((i) => i.severity === 'error').length === 0,
    issues,
    details: { totalLinks: seen.size, checkedLinks: checks.length },
  };
}

module.exports = { testLinks };
