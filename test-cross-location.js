'use strict';

/**
 * Test script: Simulates a missing cross-location link.
 *
 * Loads the Toronto page, removes all links to Brampton from the DOM,
 * then runs the interlinking check to verify it catches the gap.
 */

const { chromium } = require('playwright');
const config = require('./config');
const { fetchPublishedPages } = require('./src/crawler');
const { testInterlinking } = require('./src/testers/interlinking');

(async () => {
  console.log('\n--- Cross-Location Link Test ---\n');

  // 1. Fetch all pages
  const allPages = await fetchPublishedPages(config.siteUrl);
  console.log(`Fetched ${allPages.length} pages\n`);

  // 2. Launch browser and load the Toronto page
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();

  const torontoPage = allPages.find((p) => p.slug === 'just-sealing-toronto');
  console.log(`Loading: ${torontoPage.title} (${torontoPage.url})`);
  await page.goto(torontoPage.url, { waitUntil: 'networkidle' });

  // 3. First: run the check BEFORE removing links (should find 0 cross-location issues)
  console.log('\n[BEFORE] Running interlinking check with all links intact...');
  const resultBefore = await testInterlinking(page, torontoPage, config, allPages);
  const crossBefore = resultBefore.issues.filter((i) => i.check === 'crossLocation');
  console.log(`  Cross-location issues: ${crossBefore.length}`);
  crossBefore.forEach((i) => console.log(`    ${i.severity.toUpperCase()}: ${i.message}`));

  // 4. Remove all links to Brampton AND Vaughan from the DOM
  const removed = await page.evaluate(() => {
    let count = 0;
    document.querySelectorAll('a[href]').forEach((a) => {
      if (a.href.includes('just-sealing-brampton') || a.href.includes('just-sealing-vaughan')) {
        // Replace the link with a plain span (keeps text, removes link)
        const span = document.createElement('span');
        span.textContent = a.textContent;
        a.replaceWith(span);
        count++;
      }
    });
    return count;
  });
  console.log(`\n[MODIFIED] Removed ${removed} links to Brampton & Vaughan from the DOM`);

  // 5. Run the check AFTER removing links (should catch the missing cross-links)
  console.log('\n[AFTER] Running interlinking check with links removed...');
  const resultAfter = await testInterlinking(page, torontoPage, config, allPages);
  const crossAfter = resultAfter.issues.filter((i) => i.check === 'crossLocation');
  console.log(`  Cross-location issues: ${crossAfter.length}`);
  crossAfter.forEach((i) => console.log(`    ${i.severity.toUpperCase()}: ${i.message}`));

  // 6. Verdict
  console.log('\n--- Result ---');
  if (crossAfter.length > 0 && crossAfter.some((i) => i.details.missingLocation === 'Brampton')) {
    console.log('✔ PASS: Bot correctly detected missing Brampton cross-link');
  } else {
    console.log('✖ FAIL: Bot did not detect the missing cross-link');
  }
  if (crossAfter.some((i) => i.details.missingLocation === 'Vaughan')) {
    console.log('✔ PASS: Bot correctly detected missing Vaughan cross-link');
  }
  console.log('');

  await browser.close();
})();
