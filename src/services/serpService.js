import { env } from '../config/env.js';

function normalizeResults(items = []) {
  return items
    .filter((item) => item && item.title && item.link)
    .map((item) => ({
      title: String(item.title).trim(),
      url: String(item.link).trim(),
      snippet: item.snippet ? String(item.snippet).trim() : '',
    }));
}

async function fetchFromSerper({ queryString, timeFilter }) {
  if (!env.serperApiKey) {
    throw new Error('SERPER_API_KEY is not configured in server/.env');
  }

  const response = await fetch('https://google.serper.dev/search', {
    method: 'POST',
    headers: {
      'X-API-KEY': env.serperApiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      q: queryString,
      ...(timeFilter ? { tbs: timeFilter } : {}),
      num: 20,
    }),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Serper API error (${response.status}): ${body}`);
  }

  const data = await response.json();
  return normalizeResults(data.organic || []);
}

async function fetchFromSerpApi({ queryString, timeFilter }) {
  if (!env.serpapiKey) {
    throw new Error('SERPAPI_KEY is not configured in server/.env');
  }

  const params = new URLSearchParams({
    engine: 'google',
    q: queryString,
    api_key: env.serpapiKey,
    num: '20',
  });

  if (timeFilter) {
    params.set('tbs', timeFilter);
  }

  const response = await fetch(`https://serpapi.com/search.json?${params.toString()}`);

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`SerpApi error (${response.status}): ${body}`);
  }

  const data = await response.json();
  if (data.error) {
    if (String(data.error).toLowerCase().includes("hasn't returned any results")) {
      return [];
    }
    throw new Error(`SerpApi error: ${data.error}`);
  }

  return normalizeResults(data.organic_results || []);
}

export async function searchGoogle({ queryString, timeFilter = 'qdr:d' }) {
  if (env.serpProvider === 'serpapi') {
    return fetchFromSerpApi({ queryString, timeFilter });
  }
  if (env.serpProvider === 'serper') {
    return fetchFromSerper({ queryString, timeFilter });
  }
  throw new Error(`Unsupported SERP_PROVIDER "${env.serpProvider}". Use "serper" or "serpapi".`);
}

