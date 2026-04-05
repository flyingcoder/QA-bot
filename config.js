/**
 * QA Bot Configuration
 * Edit this file to configure the bot for your WordPress site.
 */

module.exports = {
  // WordPress site URL (no trailing slash)
  siteUrl: 'https://www.integra-built.com/',

  // Browser settings
  browser: {
    headless: !process.argv.includes('--headed'),
    // Viewport sizes to test for layout
    viewports: [
      { name: 'Desktop', width: 1280, height: 800 },
      { name: 'Tablet',  width: 768,  height: 1024 },
      { name: 'Mobile',  width: 390,  height: 844 },
    ],
  },

  // Which tests to run
  tests: {
    content:      true,   // Check headings, body text, no placeholder text
    images:       true,   // Check for broken images and missing alt text
    links:        true,   // Check for broken/dead links on each page
    layout:       true,   // Check for JS console errors and visual overflow
    interlinking: true,   // Check if service mentions are properly linked
  },

  // Link checker settings
  links: {
    // Follow links to external domains? (slower but more thorough)
    checkExternal: false,
    // HTTP request timeout in ms
    timeout: 10000,
    // Ignore these URL patterns (regex strings)
    ignore: [
      '^mailto:',
      '^tel:',
      '^#',
      '^javascript:',
    ],
  },

  // Content checks
  content: {
    // Flag these strings as placeholder / lorem ipsum text
    placeholderPatterns: [
      /lorem ipsum/i,
      /placeholder/i,
      /coming soon/i,
      /under construction/i,
      /\[.*?\]/,   // unfilled shortcodes like [contact-form]
    ],
    // Each published page must have at least this many words of body text
    minWordCount: 20,
  },

  // Interlinking checks
  interlinking: {
    // Slugs to skip as link targets (utility pages, not services)
    skipSlugs: ['contact', 'about-us', 'blogs', 'giftcard'],
  },

  // Output
  output: {
    // Directory where reports are saved (relative to project root)
    reportsDir: './reports',
    // Keep a JSON report alongside the HTML report
    jsonReport: true,
  },
};
