/**
 * A read from the Magi node past Houdini.
 *
 * Houdini keeps one record per `id`, and puts `id` into every query that can have
 * it. A list with several rows of one id (a contract's versions, its queued updates)
 * comes back as the last row repeated. Such lists are read here.
 */
import { currentGqlUrl, GQL_PROXY_VSC, gqlUpstreamHeaders } from '../client';

export async function vscQuery<T>(query: string, variables: Record<string, unknown>): Promise<T> {
	const res = await fetch(GQL_PROXY_VSC, {
		method: 'POST',
		headers: gqlUpstreamHeaders(currentGqlUrl),
		body: JSON.stringify({ query, variables })
	});
	const { data, errors } = await res.json();
	if (errors?.length || !data)
		throw new Error(errors?.[0]?.message ?? 'The Magi node did not answer. Trying again.');
	return data as T;
}
