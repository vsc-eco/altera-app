/**
 * The "Staked" list of the token page, beside NFTs and Tokens. In React and with the widget's
 * own classes, because it stands inside the widget and has to look like its other two lists.
 */
import { createElement as h, useEffect, useState, type ReactNode } from 'react';
import { filesOpen } from '$lib/migrate/files';
import { formatUnits } from '$lib/pools/listing';
import { fetchStaked, type StakedToken } from './staked';

const AGAIN = 15_000;

/** The lock of the button that opens staking, drawn like the widget's other icons. */
const icon = (...parts: ReactNode[]) =>
	h(
		'svg',
		{
			width: 14,
			height: 14,
			viewBox: '0 0 24 24',
			fill: 'none',
			stroke: 'currentColor',
			strokeWidth: 2,
			strokeLinecap: 'round',
			strokeLinejoin: 'round',
			'aria-hidden': true
		},
		...parts
	);
export const stakeIcon = () =>
	icon(
		h('rect', { x: 3, y: 11, width: 18, height: 11, rx: 2 }),
		h('path', { d: 'M7 11V7a5 5 0 0 1 10 0v4' })
	);
export const logoIcon = () =>
	icon(
		h('rect', { x: 3, y: 3, width: 18, height: 18, rx: 2 }),
		h('circle', { cx: 9, cy: 9, r: 2 }),
		h('path', { d: 'm21 15-4-4L6 21' })
	);

type Props = {
	/** A Hive account's name, or null while nobody is connected. */
	account: string | null;
	/** Somebody else's list: nothing to click. */
	readOnly: boolean;
	/** Changes when it has to be read again. */
	refreshSeq: number;
	iconOf: (t: StakedToken) => string | undefined;
	onOpen: (t: StakedToken) => void;
};

export function StakedTab({ account, readOnly, refreshSeq, iconOf, onOpen }: Props) {
	const [read, setRead] = useState<{ of: string; list: StakedToken[] } | null>(null);
	const [failed, setFailed] = useState(false);
	const [turn, setTurn] = useState(0);

	useEffect(() => {
		if (!account) return;
		let [on, timer] = [true, 0];
		fetchStaked(`hive:${account}`).then(
			(list) => {
				if (!on) return;
				setRead({ of: account, list });
				setFailed(false);
			},
			(err) => {
				console.error('Failed to read what is staked', err);
				if (!on) return;
				setFailed(true);
				timer = window.setTimeout(() => setTurn((n) => n + 1), AGAIN);
			}
		);
		return () => {
			on = false;
			clearTimeout(timer);
		};
	}, [account, refreshSeq, turn]);

	const state = (text: string) => h('div', { className: 'magi-token-state' }, text);
	const list = read?.of === account ? read?.list : undefined;
	if (!list)
		return state(
			failed
				? 'What is staked cannot be read right now. It is safe on Magi, only the list does not answer. It is asked again by itself.'
				: 'Loading…'
		);
	if (!list.length)
		return state(
			readOnly
				? `@${account} has nothing staked.`
				: filesOpen()
					? 'You have nothing staked. The lock beside a token under Tokens opens its staking.'
					: 'You have nothing staked. Staking of tokens is not open yet.'
		);
	return h(
		'div',
		{ className: 'magi-token-token-list' },
		list.map((t) => {
			const show = (units: bigint) => formatUnits(units, t.decimals);
			const parts = [
				t.leaving && `${show(t.leaving)} on the way out`,
				t.lent && `${show(t.lent)} delegated`,
				t.received && `${show(t.received)} lent to ${readOnly ? 'them' : 'you'}`
			].filter(Boolean);
			const icon = iconOf(t);
			return h(
				'div',
				{ className: 'magi-token-token-row', key: t.contractId },
				icon
					? h('img', {
							className: 'magi-token-token-icon',
							style: { objectFit: 'cover' },
							src: icon,
							alt: ''
						})
					: h('div', { className: 'magi-token-token-icon' }, t.label.slice(0, 3)),
				h(
					'div',
					{ className: 'magi-token-token-info' },
					h('span', { className: 'magi-token-token-name' }, t.name),
					h(
						'span',
						{ className: 'magi-token-token-symbol' },
						parts.length ? parts.join(', ') : t.label
					)
				),
				h(
					'div',
					{ className: 'magi-token-token-balance' },
					h('div', { className: 'magi-token-token-balance-value' }, show(t.staked)),
					h('div', { className: 'magi-token-token-balance-label' }, `${t.label} staked`)
				),
				!readOnly &&
					h(
						'div',
						{ className: 'magi-token-token-actions' },
						h(
							'button',
							{
								type: 'button',
								className: 'magi-token-icon-btn',
								title: `Stake or unstake ${t.label}`,
								'aria-label': `Stake or unstake ${t.label}`,
								onClick: () => onOpen(t)
							},
							stakeIcon()
						)
					)
			);
		})
	);
}
