'use strict';

const { chromium }             = require('playwright');
const chalk                    = require('chalk');
const ora                      = require('ora');
const path                     = require('path');
const fs                       = require('fs');

const config                   = require('../config');
const { fetchPublishedPages }  = require('./crawler');
const { testContent }          = require('./testers/content');
const { testImages }           = require('./testers/images');
const { testLinks }            = require('./testers/links');
const { testLayout }           = require('./testers/layout');
const { testInterlinking }     = require('./testers/interlinking');
const { saveReport }           = require('./reporter');

// ─────────────────────────────────────────────
//  Main entry point
// ─────────────────────────────────────────────
(async () => {
  console.log(chalk.bold('\n🤖  WordPress QA Bot (Playwright-powered)'));
  console.log(chalk.gray(`    Site: ${config.siteUrl}\n`));

  // Resolve output paths
  const reportsDir     = path.resolve(__dirname, '..', config.output.reportsDir);
  const screenshotsDir = path.join(reportsDir, 'screenshots');
  const tracesDir      = path.join(reportsDir, 'traces');
  fs.mkdirSync(screenshotsDir, { recursive: true });
  fs.mkdirSync(tracesDir, { recursive: true });

  // 1. Discover published pages via WP REST API
  let spinner = ora('Fetching published pages from WordPress REST API…').start();
  let pages;
  try {
    pages = await fetchPublishedPages(config.siteUrl);
    spinner.succeed(`Found ${chalk.bold(pages.length)} published page(s)`);
  } catch (err) {
    spinner.fail(`Failed to fetch pages: ${err.message}`);
    process.exit(1);
  }

  if (pages.length === 0) {
    console.log(chalk.yellow('No published pages found. Check your siteUrl in config.js'));
    process.exit(0);
  }

  // 2. Launch browser
  const browser = await chromium.launch({ headless: config.browser.headless });
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    userAgent: 'WordPress-QA-Bot/1.0 (Playwright)',
    viewport: config.browser.viewports[0], // start at desktop
  });

  const results = [];

  // 3. Test each page
  for (let i = 0; i < pages.length; i++) {
    const pageInfo = pages[i];
    const label    = `[${i + 1}/${pages.length}] ${pageInfo.title}`;
    spinner = ora(label).start();

    const page = await context.newPage();

    // ── Playwright network interception ──
    // Capture failed resource requests (images, scripts, stylesheets)
    const failedResources = [];
    page.on('response', (response) => {
      if (response.status() >= 400) {
        const req = response.request();
        failedResources.push({
          url:          response.url(),
          status:       response.status(),
          resourceType: req.resourceType(),
        });
      }
    });
    page.on('requestfailed', (request) => {
      failedResources.push({
        url:          request.url(),
        status:       null,
        resourceType: request.resourceType(),
        failure:      request.failure()?.errorText ?? 'unknown',
      });
    });

    // Capture console errors
    const consoleErrors = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    // Attach data to pageInfo so testers can access it
    pageInfo.consoleErrors  = consoleErrors;
    pageInfo.failedResources = failedResources;

    // ── Start Playwright tracing for this page ──
    const slug = pageInfo.slug || `page-${pageInfo.id}`;
    await context.tracing.start({ screenshots: true, snapshots: true });

    let pageResult = {
      id:            pageInfo.id,
      title:         pageInfo.title,
      url:           pageInfo.url,
      slug:          pageInfo.slug,
      checks:        [],
      overallStatus: 'pass',
      screenshots:   {},
    };

    try {
      // Navigate — wait until network is mostly idle
      const response = await page.goto(pageInfo.url, {
        waitUntil: 'networkidle',
        timeout: 30000,
      });

      // Bail early on HTTP errors
      if (response && response.status() >= 400) {
        pageResult.overallStatus = 'fail';
        pageResult.checks.push({
          check: 'http',
          passed: false,
          issues: [{
            severity: 'error',
            check: 'httpStatus',
            message: `Page returned HTTP ${response.status()}`,
          }],
        });

        // Save trace for failed pages
        const tracePath = path.join(tracesDir, `${slug}.zip`);
        await context.tracing.stop({ path: tracePath });
        pageResult.tracePath = tracePath;

        spinner.fail(`${label} — HTTP ${response.status()}`);
        results.push(pageResult);
        await page.close();
        continue;
      }

      // Wait for page to be fully interactive
      await page.waitForLoadState('domcontentloaded');

      // Run enabled tests
      const checkFns = [
        config.tests.content      && (() => testContent(page, pageInfo, config)),
        config.tests.images       && (() => testImages(page, pageInfo, config)),
        config.tests.links        && (() => testLinks(page, pageInfo, config)),
        config.tests.layout       && (() => testLayout(page, pageInfo, config)),
        config.tests.interlinking && (() => testInterlinking(page, pageInfo, config, pages)),
      ].filter(Boolean);

      for (const fn of checkFns) {
        const result = await fn();
        pageResult.checks.push(result);

        // Collect screenshots from layout tester
        if (result.details?.screenshots) {
          pageResult.screenshots = { ...pageResult.screenshots, ...result.details.screenshots };
        }
      }

      // Log failed network resources as additional info
      const failedNonImage = failedResources.filter(
        (r) => r.resourceType !== 'image' && r.status !== null
      );
      for (const r of failedNonImage) {
        const existing = pageResult.checks.find((c) => c.check === 'resources');
        const issue = {
          severity: r.status === 404 ? 'warning' : 'info',
          check: 'failedResource',
          message: `Resource failed (HTTP ${r.status || r.failure}): ${r.url} [${r.resourceType}]`,
        };
        if (existing) {
          existing.issues.push(issue);
        } else {
          pageResult.checks.push({
            check: 'resources',
            passed: true,
            issues: [issue],
            details: {},
          });
        }
      }

      // Determine overall page status
      const allIssues = pageResult.checks.flatMap((c) => c.issues ?? []);
      const hasErrors   = allIssues.some((i) => i.severity === 'error');
      const hasWarnings = allIssues.some((i) => i.severity === 'warning');
      pageResult.overallStatus = hasErrors ? 'fail' : hasWarnings ? 'warn' : 'pass';

      // Save trace only for pages with errors (saves disk space)
      if (hasErrors) {
        const tracePath = path.join(tracesDir, `${slug}.zip`);
        await context.tracing.stop({ path: tracePath });
        pageResult.tracePath = tracePath;
      } else {
        await context.tracing.stop();
      }

      const statusIcon =
        pageResult.overallStatus === 'fail' ? chalk.red('✖') :
        pageResult.overallStatus === 'warn' ? chalk.yellow('⚠') :
        chalk.green('✔');

      const issueCount = allIssues.length;
      spinner.stopAndPersist({
        symbol: statusIcon,
        text: `${label} (${issueCount} issue${issueCount !== 1 ? 's' : ''})`,
      });

    } catch (err) {
      spinner.fail(`${label} — ${err.message}`);
      pageResult.overallStatus = 'fail';
      pageResult.checks.push({
        check: 'navigation',
        passed: false,
        issues: [{
          severity: 'error',
          check: 'navigationError',
          message: `Could not load page: ${err.message}`,
        }],
      });

      // Save trace for crashes
      const tracePath = path.join(tracesDir, `${slug}.zip`);
      await context.tracing.stop({ path: tracePath }).catch(() => {});
      pageResult.tracePath = tracePath;
    }

    results.push(pageResult);
    await page.close();
  }

  await browser.close();

  // 4. Save report
  const reportPath = saveReport(results, reportsDir, config);

  // 5. Print summary
  const errors   = results.filter((r) => r.overallStatus === 'fail').length;
  const warnings = results.filter((r) => r.overallStatus === 'warn').length;
  const passed   = results.filter((r) => r.overallStatus === 'pass').length;

  console.log('\n' + chalk.bold('Summary'));
  console.log(`  ${chalk.green('✔ Passed:')}   ${passed}`);
  console.log(`  ${chalk.yellow('⚠ Warnings:')} ${warnings}`);
  console.log(`  ${chalk.red('✖ Failed:')}   ${errors}`);
  console.log(`\n  Report: ${chalk.cyan(reportPath)}`);

  // Show trace hint if any pages failed
  if (errors > 0) {
    console.log(chalk.gray(`  Traces:  npx playwright show-trace ${tracesDir}/<slug>.zip`));
  }

  console.log('');
  process.exit(errors > 0 ? 1 : 0);
})();
