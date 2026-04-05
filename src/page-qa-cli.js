'use strict';

const path = require('path');
const { runPageQa } = require('./page-qa');

/**
 * CLI for single-page QA.
 *
 * Usage:
 *   node src/page-qa-cli.js <page-url> <docx-file> [--location "Toronto"] [--site https://example.com] [--headed]
 *
 * Examples:
 *   node src/page-qa-cli.js https://example.com/services/ content/services.docx
 *   node src/page-qa-cli.js https://example.com/toronto/ content/toronto.docx --location "Toronto"
 *   node src/page-qa-cli.js https://example.com/page/ content/page.docx --site https://example.com --headed
 */

const args = process.argv.slice(2);

// Parse arguments
const flags = {};
const positional = [];

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--location' && args[i + 1]) {
    flags.location = args[++i];
  } else if (args[i] === '--site' && args[i + 1]) {
    flags.site = args[++i];
  } else if (args[i] === '--headed') {
    flags.headed = true;
  } else if (!args[i].startsWith('--')) {
    positional.push(args[i]);
  }
}

const pageUrl  = positional[0];
const docxPath = positional[1];

if (!pageUrl || !docxPath) {
  console.log(`
Single Page QA Bot — Compare a .docx content file against a live WordPress page.

Usage:
  node src/page-qa-cli.js <page-url> <docx-file> [options]

Options:
  --location "Name"   Mark as a location page (checks image filenames contain location name)
  --site <url>        WordPress site URL (auto-detected from page URL if not set)
  --headed            Show the browser window

Examples:
  node src/page-qa-cli.js https://example.com/services/ content/services.docx
  node src/page-qa-cli.js https://example.com/toronto/ content/toronto.docx --location "Toronto"
`);
  process.exit(0);
}

// Resolve docx path
const resolvedDocx = path.resolve(docxPath);

// Auto-detect site URL from page URL
const siteUrl = flags.site || new URL(pageUrl).origin;

runPageQa({
  pageUrl,
  docxPath: resolvedDocx,
  siteUrl,
  locationName: flags.location || null,
  headed: flags.headed || false,
});
