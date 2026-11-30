import siteLinkHtml from '../../../dist/obs-widgets/site-link/index.html';

const SITE_LINK_PAGES = new Set(['/site-link', '/site-link/', '/live/site']);

export default {
  fetch(request: Request): Response {
    const { pathname } = new URL(request.url);
    if (SITE_LINK_PAGES.has(pathname)) {
      return new Response(siteLinkHtml, {
        headers: {
          'Cache-Control': 'no-store',
          'Content-Type': 'text/html; charset=utf-8',
          'X-Robots-Tag': 'noindex, nofollow',
        },
      });
    }
    return new Response('Not found', { status: 404 });
  },
};
