/**
 * Routes a visitor can open without connecting a wallet.
 *
 * The swap screen (`/`) and the pools list (`/pools`) only READ public chain
 * data, so sending a logged-out visitor from either to a sign-in page is a redirect
 * for nothing — and on `/` it is exactly the "page with redirect" Google
 * flagged in November. Anything that needs an account (adding liquidity,
 * swapping) asks for one in place through the connect dialog instead.
 *
 * `/preferences` is public for a different reason (owner 21.12): every setting
 * on it — theme, network preset, which GraphQL/Hive servers to talk to — is
 * stored in this browser and read before any account exists. The cog that
 * opens it is in the header logged out as well, so the guard made a live-looking
 * button bounce you back to `/` with the connect dialog on top, for a page
 * that never asks who you are. A visitor who needs to point the app at the
 * testnet has to do it BEFORE signing in, which is exactly when it was shut.
 *
 * `/migrate` because its link is what issuers are sent. Without an account it says what it
 * does and whom to connect. The guard put them on the swap screen, which said neither.
 *
 * `/custom-tokens` for the same reason: "Make a new token" is in the menu for everybody.
 *
 * `/approvals` because what magi.dao is asked to approve is nobody's secret. Only its
 * members get buttons there.
 *
 * The `(authed)` guard reads this list, so a page is public here or nowhere.
 */
export const PUBLIC_ROUTES = [
	'/',
	'/pools',
	'/preferences',
	'/migrate',
	'/custom-tokens',
	'/approvals'
] as const;

export function isPublicRoute(pathname: string): boolean {
	return (PUBLIC_ROUTES as readonly string[]).includes(pathname);
}
