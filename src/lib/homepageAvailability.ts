import { databaseDeadline } from './databaseFetch';
import fallbackHtml from './homepageUnavailable.html?raw';

export function homepageUnavailable() {
  return new Response(fallbackHtml, {
    status: 503,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'Retry-After': '60',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}

export async function renderHomepage(render: () => Promise<Response>, budgetMs = 5000) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<Response>((resolve) => {
    timer = setTimeout(() => {
      resolve(homepageUnavailable());
      controller.abort();
    }, budgetMs);
  });
  try {
    return await Promise.race([databaseDeadline.run(controller.signal, render), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
