/**
 * A node that takes a request and never answers must not leave a page waiting without a
 * word. dhive alone tries its nodes for a minute.
 */
export function inTime<T>(answer: Promise<T>, who: string, ms = 10_000): Promise<T> {
	let timer: ReturnType<typeof setTimeout>;
	const late = new Promise<never>((_, no) => {
		timer = setTimeout(() => no(new Error(`${who} did not answer.`)), ms);
	});
	return Promise.race([answer, late]).finally(() => clearTimeout(timer));
}
