'use strict';

const axios = require('axios');

/**
 * Fetches all published pages from the WordPress REST API.
 * Handles pagination automatically.
 *
 * @param {string} siteUrl - Base URL of the WordPress site
 * @returns {Promise<Array>} Array of page objects { id, title, url, slug }
 */
async function fetchPublishedPages(siteUrl) {
  const base = siteUrl.replace(/\/$/, '');
  const apiBase = `${base}/wp-json/wp/v2`;
  const pages = [];

  // Collect published pages
  pages.push(...await fetchAll(`${apiBase}/pages`, { status: 'publish' }));

  // Optionally collect published posts too (remove if you only want pages)
  // pages.push(...await fetchAll(`${apiBase}/posts`, { status: 'publish' }));

  return pages.map((p) => ({
    id:    p.id,
    title: p.title?.rendered ?? `Page ${p.id}`,
    url:   p.link,
    slug:  p.slug,
    type:  p.type,
  }));
}

/**
 * Generic paginated fetcher for the WP REST API.
 */
async function fetchAll(endpoint, params = {}) {
  const results = [];
  let page = 1;
  const perPage = 100;

  while (true) {
    let response;
    try {
      response = await axios.get(endpoint, {
        params: { ...params, per_page: perPage, page },
        timeout: 15000,
      });
    } catch (err) {
      const status = err.response?.status;
      // 400 / 404 from WP usually means "no posts of this type" — treat as empty
      if (status === 400 || status === 404) break;
      throw new Error(`WP REST API error at ${endpoint}: ${err.message}`);
    }

    const items = response.data;
    if (!Array.isArray(items) || items.length === 0) break;

    results.push(...items);

    const totalPages = parseInt(response.headers['x-wp-totalpages'] ?? '1', 10);
    if (page >= totalPages) break;
    page++;
  }

  return results;
}

module.exports = { fetchPublishedPages };
