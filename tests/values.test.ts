import { describe, expect, it } from 'vitest';
import type { CssSetting, Section } from '../src/parse';
import { cleanText, colorVars, compute, ownedClasses, parseColor, textValue } from '../src/values';

const S = (settings: Partial<CssSetting>[], id = 'sec'): Section => ({ id, name: id, collapsed: false, source: 't', settings: settings as CssSetting[] });
const light = { dark: false, pro: false };
const dark = { dark: true, pro: false };

describe('class settings', () => {
	const sec = S([
		{ id: 'tog', type: 'class-toggle', title: 'T', default: true },
		{ id: 'sel', type: 'class-select', title: 'S', default: 'opt-a', options: ['opt-a', { label: 'B', value: 'opt-b' }] },
	]);
	it('uses defaults with no saved value', () => {
		const r = compute([sec], {}, light);
		expect(r.classes.sort()).toEqual(['opt-a', 'tog']);
		expect(r.vars).toEqual({});
	});
	it('a class-toggle sets a class and never a variable', () => {
		const r = compute([sec], { 'sec@@tog': false }, light);
		expect(r.classes).toEqual(['opt-a']);
		expect(Object.keys(r.vars)).toEqual([]);
	});
	it('a class-select change leaves only the new class', () => {
		const r = compute([sec], { 'sec@@sel': 'opt-b' }, light);
		expect(r.classes).toContain('opt-b');
		expect(r.classes).not.toContain('opt-a');
		expect(ownedClasses([sec]).sort()).toEqual(['opt-a', 'opt-b', 'tog']);
	});
	it('none gives no class, an unknown option is a problem and falls back', () => {
		expect(compute([sec], { 'sec@@sel': 'none' }, light).classes).toEqual(['tog']);
		const r = compute([sec], { 'sec@@sel': 'evil class' }, light);
		expect(r.problems).toEqual(['sec@@sel']);
		expect(r.classes).toContain('opt-a');
	});
	it('a wrong type for a toggle is a problem, not a crash', () => {
		const r = compute([sec], { 'sec@@tog': 'yes' }, light);
		expect(r.problems).toEqual(['sec@@tog']);
	});
});

describe('variables', () => {
	it('a variable setting sets a variable and never a class', () => {
		const sec = S([{ id: 'w', type: 'variable-number', title: 'W', default: 4, format: 'px' }]);
		const r = compute([sec], { 'sec@@w': 12 }, light);
		expect(r.vars).toEqual({ w: '12px' });
		expect(r.classes).toEqual([]);
	});
	it('no saved number sets nothing, an empty value is never undefinedpx', () => {
		const sec = S([{ id: 'w', type: 'variable-number-slider', title: 'W', default: 4, format: 'px' }]);
		expect(compute([sec], {}, light).vars).toEqual({});
		const r = compute([sec], { 'sec@@w': '' }, light);
		expect(JSON.stringify(r.vars)).not.toContain('undefined');
		expect(r.problems).toEqual(['sec@@w']);
		expect(compute([sec], { 'sec@@w': null }, light).vars).toEqual({});
		expect(compute([sec], { 'sec@@w': '7' }, light).vars).toEqual({ w: '7px' });
	});
	it('text with quotes, and "" gives an empty value', () => {
		const sec = S([{ id: 'f', type: 'variable-text', title: 'F', default: 'x', quotes: true }]);
		expect(compute([sec], { 'sec@@f': 'Inter' }, light).vars).toEqual({ f: "'Inter'" });
		expect(compute([sec], { 'sec@@f': '""' }, light).vars).toEqual({ f: '' });
	});
	it('a text value cannot break out of the rule', () => {
		const sec = S([{ id: 'f', type: 'variable-text', title: 'F', default: 'x' }]);
		const v = compute([sec], { 'sec@@f': 'red; } body { display: none' }, light).vars.f!;
		expect(v).not.toMatch(/[;{}]/);
		expect(textValue("it's", true)).toBe("'it\\'s'");
	});
	it('an unsafe id is skipped', () => {
		const sec = S([{ id: 'a b;', type: 'variable-text', title: 'F' }]);
		expect(compute([sec], { 'sec@@a b;': 'x' }, light).vars).toEqual({});
	});
});

describe('colors', () => {
	it('parses hex, rgb and hsl forms', () => {
		expect(parseColor('#abc')).toEqual({ r: 170, g: 187, b: 204, a: 1 });
		expect(parseColor('#ff000080')!.a).toBeCloseTo(0.502, 2);
		expect(parseColor('rgb(1 2 3 / 50%)')).toEqual({ r: 1, g: 2, b: 3, a: 0.5 });
		expect(parseColor('rgba(10, 20, 30, 0.4)')).toEqual({ r: 10, g: 20, b: 30, a: 0.4 });
		const h = parseColor('hsl(120deg 100% 50%)')!;
		expect([Math.round(h.r), Math.round(h.g), Math.round(h.b)]).toEqual([0, 255, 0]);
		expect(parseColor('red')).toBeNull();
		expect(parseColor('#12')).toBeNull();
		expect(parseColor('rgb(NaN, 0, 0)')).toBeNull();
		expect(parseColor(5)).toBeNull();
	});
	it('gives all 8 formats', () => {
		const c = '#ff8000';
		expect(colorVars('c', 'hex', c, false)).toEqual([['c', '#ff8000']]);
		expect(colorVars('c', 'rgb', c, false)).toEqual([['c', 'rgb(255, 128, 0)']]);
		expect(colorVars('c', 'rgb-values', c, false)).toEqual([['c', '255, 128, 0']]);
		expect(colorVars('c', 'rgb-split', c, false)).toEqual([
			['c-r', '255'],
			['c-g', '128'],
			['c-b', '0'],
		]);
		expect(colorVars('c', 'hsl', c, false)).toEqual([['c', 'hsl(30.12, 100%, 50%)']]);
		expect(colorVars('c', 'hsl-values', c, false)).toEqual([['c', '30.12, 100%, 50%']]);
		expect(colorVars('c', 'hsl-split', c, false)).toEqual([
			['c-h', '30.12'],
			['c-s', '100%'],
			['c-l', '50%'],
		]);
		expect(colorVars('c', 'hsl-split-decimal', c, false)).toEqual([
			['c-h', '30.12'],
			['c-s', '1'],
			['c-l', '0.5'],
		]);
	});
	it('opacity adds alpha, no opacity drops it', () => {
		expect(colorVars('c', 'rgb', 'rgba(255, 0, 0, 0.5)', true)).toEqual([['c', 'rgba(255, 0, 0, 0.5)']]);
		expect(colorVars('c', 'rgb', 'rgba(255, 0, 0, 0.5)', false)).toEqual([['c', 'rgb(255, 0, 0)']]);
		expect(colorVars('c', 'rgb-split', '#ff000080', true)!.map((x) => x[0])).toEqual(['c-r', 'c-g', 'c-b', 'c-a']);
		expect(colorVars('c', 'hex', '#ff000080', false)).toEqual([['c', '#ff0000']]);
	});
	it('var(--x) passes for hex, rgb and hsl and fails for split formats', () => {
		expect(colorVars('c', 'hex', 'var(--text-accent)', false)).toEqual([['c', 'var(--text-accent)']]);
		expect(colorVars('c', 'rgb-split', 'var(--text-accent)', false)).toBeNull();
	});
	it('alt-format adds the second variable', () => {
		const sec = S([{ id: 'c', type: 'variable-color', title: 'C', format: 'hex', 'alt-format': [{ id: 'c-rgb', format: 'rgb-values' }] }]);
		expect(compute([sec], { 'sec@@c': '#000000' }, light).vars).toEqual({ c: '#000000', 'c-rgb': '0, 0, 0' });
	});
	it('one bad color skips only that setting (issue 230)', () => {
		const sec = S([
			{ id: 'bad', type: 'variable-color', title: 'B', format: 'hex' },
			{ id: 'good', type: 'variable-color', title: 'G', format: 'hex' },
			{ id: 'tog', type: 'class-toggle', title: 'T' },
		]);
		const r = compute([sec], { 'sec@@bad': '#zzzzzz', 'sec@@good': '#111111', 'sec@@tog': true }, light);
		expect(r.problems).toEqual(['sec@@bad']);
		expect(r.vars).toEqual({ good: '#111111' });
		expect(r.classes).toEqual(['tog']);
	});
	it('a themed color uses the dark value in dark mode and the light value in light mode', () => {
		const sec = S([{ id: 't', type: 'variable-themed-color', title: 'T', format: 'hex', 'default-light': '#fff', 'default-dark': '#000' }]);
		const v = { 'sec@@t@@light': '#eeeeee', 'sec@@t@@dark': '#222222' };
		expect(compute([sec], v, light).vars).toEqual({ t: '#eeeeee' });
		expect(compute([sec], v, dark).vars).toEqual({ t: '#222222' });
		expect(compute([sec], { 'sec@@t@@light': '#eeeeee' }, dark).vars).toEqual({});
	});
	it('color-gradient runs only with Pro', () => {
		const sec = S([
			{ id: 'from', type: 'variable-color', title: 'F', format: 'hex' },
			{ id: 'to', type: 'variable-color', title: 'T', format: 'hex' },
			{ id: 'grad', type: 'color-gradient', title: 'G', from: 'from', to: 'to', step: 50, format: 'hex' },
		]);
		const v = { 'sec@@from': '#000000', 'sec@@to': '#ffffff' };
		expect(Object.keys(compute([sec], v, light).vars)).toEqual(['from', 'to']);
		const pro = compute([sec], v, { dark: false, pro: true }).vars;
		expect(pro['grad-0']).toBe('#000000');
		expect(pro['grad-100']).toBe('#ffffff');
		expect(pro['grad-50']).toBe('#808080');
	});
	it('rejects dot-only NaN colors, strips BOM, and guards non-finite gradient steps', () => {
		expect(parseColor('rgb(., 0, 0)')).toBeNull();
		expect(parseColor('hsl(-., 50%, 50%)')).toBeNull();
		expect(parseColor('\uFEFF#112233')).toEqual({ r: 17, g: 34, b: 51, a: 1 });
		expect(cleanText('\uFEFFabc;}\r\n')).toBe('abc');
		expect(cleanText(null as unknown as string)).toBe('');
		const sec = S([
			{ id: 'from', type: 'variable-color', title: 'F', format: 'hex' },
			{ id: 'to', type: 'variable-color', title: 'T', format: 'hex' },
			{ id: 'grad', type: 'color-gradient', title: 'G', from: 'from', to: 'to', step: Number.POSITIVE_INFINITY, pad: -3, format: 'hex' },
		]);
		const res = compute([sec], { 'sec@@from': '#000000', 'sec@@to': '#ffffff' }, { dark: false, pro: true });
		expect(res.vars['grad-0']).toBeUndefined();
		expect(compute(null as unknown as [], null as unknown as Record<string, unknown>, light)).toEqual({ vars: {}, classes: [], problems: [] });
	});
});
