'use strict';

/**
 * Interlinking Tester
 * Checks if text that mentions other services/pages is properly linked.
 *
 * For each published page, builds keyword patterns (from titles, slugs, and
 * related phrases). Then on the current page, finds text nodes that mention
 * those keywords and checks whether they are wrapped in a link to the
 * correct destination.
 */

/**
 * Detect the brand/company name by finding the common prefix across page titles.
 * e.g. "Just Sealing Toronto", "Just Sealing Brampton" → "Just Sealing"
 */
function detectBrandName(allPages) {
  const titles = allPages.map((p) => p.title.trim());
  if (titles.length < 3) return null;

  // Count how many titles start with the same 2+ word prefix
  const prefixCounts = {};
  for (const title of titles) {
    const words = title.split(/\s+/);
    for (let len = 2; len <= words.length; len++) {
      const prefix = words.slice(0, len).join(' ');
      prefixCounts[prefix] = (prefixCounts[prefix] || 0) + 1;
    }
  }

  // Find longest prefix that appears in 3+ titles
  let brand = null;
  for (const [prefix, count] of Object.entries(prefixCounts)) {
    if (count >= 3 && (!brand || prefix.length > brand.length)) {
      brand = prefix;
    }
  }
  return brand;
}

/**
 * Build a keyword map from all published pages.
 */
function buildKeywordMap(allPages) {
  const brandName = detectBrandName(allPages);
  const brandLower = brandName?.toLowerCase();

  return allPages.map((page) => {
    const title = page.title.trim();
    const titleLower = title.toLowerCase();
    const patterns = [];

    // Determine if this is a "location page" (brand + location)
    // e.g. "Just Sealing Toronto" where "Just Sealing" is the brand
    const isLocationPage = brandLower && titleLower.startsWith(brandLower)
      && titleLower !== brandLower;

    // Service keywords — what makes this page unique
    let serviceKeywords = [];

    if (isLocationPage) {
      // For location pages, only match the FULL title
      // "Just Sealing Toronto" — must match all 3 words, not just "Just Sealing"
      patterns.push({
        regex: new RegExp(`\\b${escapeRegex(title)}\\b`, 'gi'),
        confidence: 'high',
        keyword: title,
      });

      // Also match the location-specific slug phrase
      if (page.slug) {
        const slugPhrase = page.slug.replace(/-/g, ' ');
        patterns.push({
          regex: new RegExp(`\\b${escapeRegex(slugPhrase)}\\b`, 'gi'),
          confidence: 'high',
          keyword: slugPhrase,
        });
      }
    } else {
      // For service pages like "Interlock Sealing", "Epoxy Flooring"
      // Match the full title
      patterns.push({
        regex: new RegExp(`\\b${escapeRegex(title)}\\b`, 'gi'),
        confidence: 'high',
        keyword: title,
      });

      // Match slug-derived phrase if different
      if (page.slug) {
        const slugPhrase = page.slug.replace(/-/g, ' ');
        if (slugPhrase.toLowerCase() !== titleLower) {
          patterns.push({
            regex: new RegExp(`\\b${escapeRegex(slugPhrase)}\\b`, 'gi'),
            confidence: 'high',
            keyword: slugPhrase,
          });
        }
      }

      // Stem variations — only for service pages with 2+ words
      const titleWords = titleLower.split(/\s+/);
      if (titleWords.length >= 2) {
        // Skip if the title IS the brand name
        if (titleLower !== brandLower) {
          const stemCombos = getStemCombinations(titleWords);
          for (const combo of stemCombos) {
            if (combo.toLowerCase() === titleLower) continue;
            // Skip if stem combo equals the brand name
            if (brandLower && combo.toLowerCase() === brandLower) continue;
            patterns.push({
              regex: new RegExp(`\\b${escapeRegex(combo)}\\b`, 'gi'),
              confidence: 'medium',
              keyword: combo,
            });
          }
        }
      }

      // Build service keywords for contextual matching
      // e.g. "Interlock Sealing" → also match paragraphs talking about "interlock" + "seal"
      if (titleWords.length >= 2 && titleLower !== brandLower) {
        serviceKeywords = titleWords.filter((w) => {
          // Exclude generic words and the brand name words
          const generic = ['the', 'and', 'or', 'a', 'an', 'for', 'in', 'on', 'at', 'to'];
          if (generic.includes(w)) return false;
          if (brandLower && brandLower.split(/\s+/).includes(w)) return false;
          return w.length >= 4; // skip very short words
        });
      }
    }

    return {
      ...page,
      patterns,
      serviceKeywords,
      isLocationPage,
    };
  });
}

/**
 * Get stem variations for a word.
 */
function getStemVariations(word) {
  const variations = new Set([word]);
  if (word.endsWith('ing')) {
    variations.add(word.slice(0, -3));
    variations.add(word.slice(0, -3) + 'e');
  }
  if (word.endsWith('tion')) {
    variations.add(word.slice(0, -4));
    variations.add(word.slice(0, -4) + 'e');
  }
  if (word.endsWith('s') && !word.endsWith('ss')) variations.add(word.slice(0, -1));
  if (!word.endsWith('s')) variations.add(word + 's');
  return variations;
}

function getStemCombinations(words) {
  const combos = new Set();
  const allVariations = words.map((w) => [...getStemVariations(w)]);
  if (allVariations.length >= 2) {
    for (const v1 of allVariations[0]) {
      for (const v2 of allVariations[1]) {
        combos.add(`${v1} ${v2}`);
      }
    }
  }
  return [...combos];
}

/**
 * Main test function.
 */
async function testInterlinking(page, pageInfo, config, allPages) {
  const issues = [];

  // Build keyword map (excluding the current page)
  const skipSlugs = new Set(config.interlinking?.skipSlugs ?? []);
  const keywordMap = buildKeywordMap(allPages).filter(
    (p) => p.url !== pageInfo.url && p.id !== pageInfo.id
  );

  // Get text data from the page: linked text and unlinked text nodes
  const pageData = await page.evaluate(() => {
    const main =
      document.querySelector('main') ||
      document.querySelector('article') ||
      document.querySelector('.entry-content') ||
      document.querySelector('#content') ||
      document.body;

    // Exclude header, footer, navigation from content analysis
    const excludeSelectors = ['header', 'footer', 'nav', '.nav', '.menu', '.sidebar', '#sidebar'];
    const excluded = new Set();
    excludeSelectors.forEach((sel) => {
      document.querySelectorAll(sel).forEach((el) => excluded.add(el));
    });

    function isExcluded(node) {
      let el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
      while (el) {
        if (excluded.has(el)) return true;
        el = el.parentElement;
      }
      return false;
    }

    // Links in main content (for service interlinking)
    const links = [];
    main.querySelectorAll('a[href]').forEach((a) => {
      if (isExcluded(a)) return;
      links.push({
        href: a.href,
        text: a.innerText.trim().toLowerCase(),
      });
    });

    // ALL links on the entire page including nav/footer (for cross-location check)
    const allPageLinks = [];
    document.querySelectorAll('a[href]').forEach((a) => {
      allPageLinks.push({
        href: a.href,
        text: a.innerText.trim().toLowerCase(),
      });
    });

    // Unlinked text nodes in main content (skip nav/header/footer)
    const unlinkedTexts = [];
    const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const text = node.textContent.trim();
      if (text.length < 5) continue;
      if (isExcluded(node)) continue;

      // Check if inside a link
      let parent = node.parentElement;
      let insideLink = false;
      while (parent && parent !== main) {
        if (parent.tagName === 'A') { insideLink = true; break; }
        parent = parent.parentElement;
      }

      if (!insideLink) {
        let block = node.parentElement;
        while (block && !['P', 'DIV', 'LI', 'H1', 'H2', 'H3', 'H4', 'SECTION', 'SPAN', 'TD'].includes(block.tagName)) {
          block = block.parentElement;
        }
        unlinkedTexts.push({
          text,
          blockText: block?.innerText?.trim().slice(0, 300) || text,
          tag: block?.tagName || 'UNKNOWN',
        });
      }
    }

    return { links, allPageLinks, unlinkedTexts };
  });

  // For each target page, check if mentioned but not linked
  for (const target of keywordMap) {
    if (skipSlugs.has(target.slug)) continue;

    // Check if any existing link already points to this target
    const targetPath = new URL(target.url).pathname.replace(/\/$/, '');
    const alreadyLinked = pageData.links.some((link) => {
      try {
        return new URL(link.href).pathname.replace(/\/$/, '') === targetPath;
      } catch { return false; }
    });

    // Search for keyword mentions in unlinked text
    let matched = false;
    for (const pattern of target.patterns) {
      const mentions = [];

      for (const { text, blockText, tag } of pageData.unlinkedTexts) {
        const match = text.match(pattern.regex);
        if (match) {
          const alreadyFound = mentions.some((m) => m.blockText === blockText);
          if (!alreadyFound) {
            mentions.push({ matchedText: match[0], blockText, tag });
          }
        }
      }

      if (mentions.length === 0) continue;
      matched = true;

      if (alreadyLinked) {
        // Linked somewhere else — just inform about additional mention opportunities
        if (pattern.confidence === 'high') {
          issues.push({
            severity: 'info',
            check: 'interlinking',
            message: `"${target.title}" is linked on this page, but ${mentions.length} additional text mention(s) could also link to it`,
            element: target.url,
            details: {
              target: target.title,
              targetUrl: target.url,
              mentions: mentions.slice(0, 2).map((m) => ({
                text: m.matchedText, context: m.blockText.slice(0, 150), tag: m.tag,
              })),
              alreadyLinked: true,
            },
          });
        }
      } else {
        // NOT linked — this is the key finding
        const severity = pattern.confidence === 'high' ? 'warning' : 'info';
        issues.push({
          severity,
          check: 'interlinking',
          message: `Text mentions "${mentions[0].matchedText}" but has no link to ${target.url}`,
          element: target.url,
          details: {
            target: target.title,
            targetUrl: target.url,
            mentions: mentions.slice(0, 3).map((m) => ({
              text: m.matchedText, context: m.blockText.slice(0, 150), tag: m.tag,
            })),
            alreadyLinked: false,
            confidence: pattern.confidence,
          },
        });
      }

      // Only report highest confidence match per target
      break;
    }

    // Contextual matching: if no exact match found and the page has service keywords,
    // scan for paragraphs that discuss the service topic
    if (!matched && !alreadyLinked && target.serviceKeywords.length >= 2) {
      for (const { text, blockText, tag } of pageData.unlinkedTexts) {
        const blockLower = blockText.toLowerCase();
        const matchCount = target.serviceKeywords.filter((kw) => blockLower.includes(kw)).length;
        // If the block mentions most of the service keywords, suggest a link
        if (matchCount >= target.serviceKeywords.length) {
          issues.push({
            severity: 'info',
            check: 'interlinking',
            message: `This paragraph discusses "${target.title}" topics but doesn't link to ${target.url}`,
            element: target.url,
            details: {
              target: target.title,
              targetUrl: target.url,
              mentions: [{
                text: target.serviceKeywords.join(' + '),
                context: blockText.slice(0, 150),
                tag,
              }],
              alreadyLinked: false,
              confidence: 'contextual',
            },
          });
          break; // One suggestion per target is enough
        }
      }
    }
  }

  // ── Cross-location link audit ──
  // If the current page is a location page, check it links to all other location pages
  // (anywhere on the page — nav, footer, body all count)
  const currentIsLocation = keywordMap.some(() => {
    const brandName = detectBrandName(allPages);
    return brandName && pageInfo.title.toLowerCase().startsWith(brandName.toLowerCase())
      && pageInfo.title.toLowerCase() !== brandName.toLowerCase();
  });

  if (currentIsLocation) {
    const otherLocationPages = keywordMap.filter((p) => p.isLocationPage);

    for (const locPage of otherLocationPages) {
      const locPath = new URL(locPage.url).pathname.replace(/\/$/, '');
      const hasLink = pageData.allPageLinks.some((link) => {
        try {
          return new URL(link.href).pathname.replace(/\/$/, '') === locPath;
        } catch { return false; }
      });

      if (!hasLink) {
        // Extract the location name (e.g. "Toronto" from "Just Sealing Toronto")
        const brandName = detectBrandName(allPages);
        const locationName = locPage.title.replace(brandName, '').trim();

        issues.push({
          severity: 'warning',
          check: 'crossLocation',
          message: `No link to ${locationName} location page (${locPage.url}) found anywhere on this page`,
          element: locPage.url,
          details: {
            target: locPage.title,
            targetUrl: locPage.url,
            locationType: 'location-to-location',
            currentLocation: pageInfo.title.replace(brandName, '').trim(),
            missingLocation: locationName,
            mentions: [],
            alreadyLinked: false,
            confidence: 'high',
          },
        });
      }
    }
  }

  // Also check: do service pages link to at least one location page?
  const brandName = detectBrandName(allPages);
  const currentIsService = !currentIsLocation
    && !skipSlugs.has(pageInfo.slug)
    && pageInfo.slug !== 'home-page'
    && pageInfo.slug !== '';

  if (currentIsService) {
    const locationPages = keywordMap.filter((p) => p.isLocationPage);
    if (locationPages.length > 0) {
      const linksToAnyLocation = locationPages.some((locPage) => {
        const locPath = new URL(locPage.url).pathname.replace(/\/$/, '');
        return pageData.allPageLinks.some((link) => {
          try {
            return new URL(link.href).pathname.replace(/\/$/, '') === locPath;
          } catch { return false; }
        });
      });

      if (!linksToAnyLocation) {
        const locationNames = locationPages.map((p) =>
          p.title.replace(brandName || '', '').trim()
        ).join(', ');
        issues.push({
          severity: 'info',
          check: 'crossLocation',
          message: `This service page doesn't link to any location pages (${locationNames})`,
          element: locationPages[0].url,
          details: {
            target: 'Location Pages',
            targetUrl: locationPages[0].url,
            locationType: 'service-to-location',
            missingLocations: locationPages.map((p) => ({
              title: p.title,
              url: p.url,
            })),
            mentions: [],
            alreadyLinked: false,
            confidence: 'high',
          },
        });
      }
    }
  }

  return {
    check: 'interlinking',
    passed: issues.filter((i) => i.severity === 'error').length === 0,
    issues,
    details: {
      targetPagesChecked: keywordMap.filter((p) => !skipSlugs.has(p.slug)).length,
      totalSuggestions: issues.length,
    },
  };
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

module.exports = { testInterlinking, buildKeywordMap };
