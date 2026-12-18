import { redirect } from '@sveltejs/kit';

/**
 * `/login` is gone. This forwards it to the front door, permanently.
 *
 * It was a second landing page whose whole job was to hold a Connect button,
 * and being thrown onto it is what made a guarded link end up somewhere that
 * looked nothing like the app. Every guard now sends people to `/` with the
 * connect dialog open instead, so nothing inside OsaSwap links here any more.
 *
 * An endpoint rather than a page, deliberately: there is no component to
 * render, and so no way for a login page to come back. What is left is for
 * links made before it went — bookmarks, and the URL itself, which was
 * indexable (`seo.ts`) and so may sit in a search result. A 308 passes those
 * on to `/`, the page their canonical tag already pointed at; a 404 would
 * have thrown them away.
 */
export const GET = () => redirect(308, '/');
