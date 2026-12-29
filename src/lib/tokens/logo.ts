/**
 * A logo for a token, from any picture its owner picks.
 *
 * The owner signs it into Hive, beside the call that makes or moves the token or alone to
 * change it. Our machines check who signed, and publish it (he-migration, logos).
 */
import type { Operation } from '@hiveio/dhive';
import { vscNetworkId } from '../../client';

/** The side in pixels of what is published (he-migration, icons.Size). */
const SIDE = 96;
/** Hive takes 8,192 characters in one operation. The rest of it is 480 at most. */
const MOST = 7_700;

const NOT_A_PICTURE = 'This file is not a picture we can read. Take a PNG, JPG, WebP or SVG.';

async function load(file: Blob): Promise<HTMLImageElement> {
	const url = URL.createObjectURL(file);
	try {
		const img = new Image();
		img.src = url;
		await img.decode();
		return img;
	} catch {
		throw new Error(NOT_A_PICTURE);
	} finally {
		URL.revokeObjectURL(url);
	}
}

/** What of the picture lands where in the square. */
export function place(w: number, h: number, whole: boolean) {
	const scale = (whole ? Math.max : Math.min)(w, h);
	const [dw, dh] = [(w / scale) * SIDE, (h / scale) * SIDE];
	return { x: (SIDE - dw) / 2, y: (SIDE - dh) / 2, w: dw, h: dh };
}

/**
 * Any picture as a small square, as a data URL. One with nothing see-through in it fills
 * the circle and loses what sticks out; a cut-out one stays whole.
 */
export async function makeLogo(file: Blob): Promise<string> {
	const img = await load(file);
	// An SVG can come without a size.
	const [w, h] = [img.naturalWidth || SIDE, img.naturalHeight || SIDE];
	const canvas = document.createElement('canvas');
	canvas.width = canvas.height = SIDE;
	const ctx = canvas.getContext('2d', { willReadFrequently: true });
	if (!ctx) throw new Error('This browser cannot read pictures. Try another one.');
	ctx.imageSmoothingQuality = 'high';
	const draw = (whole: boolean) => {
		const p = place(w, h, whole);
		ctx.clearRect(0, 0, SIDE, SIDE);
		ctx.drawImage(img, p.x, p.y, p.w, p.h);
		return ctx.getImageData(0, 0, SIDE, SIDE).data;
	};
	const clear = (px: Uint8ClampedArray) => px.some((v, i) => i % 4 === 3 && v < 250);
	// Filled, the square has see-through places only where the picture itself has them.
	const filled = draw(false);
	if (!filled.some((v, i) => i % 4 === 3 && v > 0)) throw new Error('This picture is empty.');
	if (clear(filled)) draw(true);

	const small = (type: string, quality?: number) => {
		const url = canvas.toDataURL(type, quality);
		return url.startsWith(`data:${type};`) && url.split(',')[1].length <= MOST ? url : '';
	};
	const asIs =
		small('image/png') ||
		small('image/webp', 0.9) ||
		small('image/webp', 0.75) ||
		small('image/webp', 0.5);
	if (asIs) return asIs;
	// Safari makes no WebP. JPEG knows nothing see-through.
	ctx.globalCompositeOperation = 'destination-over';
	ctx.fillStyle = '#fff';
	ctx.fillRect(0, 0, SIDE, SIDE);
	const jpeg = small('image/jpeg', 0.85) || small('image/jpeg', 0.6) || small('image/jpeg', 0.35);
	if (!jpeg) throw new Error(NOT_A_PICTURE);
	return jpeg;
}

/**
 * `token`: its contract, or the name of one that is moving over, or of a new one that is
 * asked for with `ask`.
 */
export const logoOp = (me: string, token: string, logo: string, ask?: string): Operation => [
	'custom_json',
	{
		required_auths: [me],
		required_posting_auths: [],
		id: 'magi.token_logo',
		json: JSON.stringify({ net_id: vscNetworkId, token, ask, image: logo.split(',')[1] })
	}
];
