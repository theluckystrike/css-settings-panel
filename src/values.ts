// Turns sections and saved values into CSS custom properties and body classes. Pure.
// Keys are the keys of Style Settings: sectionId@@settingId, and @@light or @@dark for a themed color.
import type { CssSetting, Section } from './parse';

export type Values = Record<string, unknown>;

export const COLOR_FORMATS = ['hex', 'rgb', 'rgb-values', 'rgb-split', 'hsl', 'hsl-values', 'hsl-split', 'hsl-split-decimal'] as const;
export type ColorFormat = (typeof COLOR_FORMATS)[number];

export interface Rgba {
	r: number;
	g: number;
	b: number;
	a: number;
}

export interface Applied {
	/** Custom property name (no leading dashes) to value. */
	vars: Record<string, string>;
	/** Body classes that are on now. */
	classes: string[];
	/** Keys with a saved value that cannot be used. Each one skips only its own setting. */
	problems: string[];
}

export function key(sectionId: string, settingId: string, mode?: 'light' | 'dark'): string {
	return mode ? `${sectionId}@@${settingId}@@${mode}` : `${sectionId}@@${settingId}`;
}

const NAME = /^[A-Za-z0-9_-]+$/;
/** True for a name that is safe as a custom property or a class. */
export function safeName(n: unknown): n is string {
	return typeof n === 'string' && NAME.test(n);
}

function clamp(n: number, lo: number, hi: number): number {
	return Math.min(hi, Math.max(lo, n));
}

function num(part: string, max: number): number {
	const p = part.trim();
	if (p.endsWith('%')) return (parseFloat(p) / 100) * max;
	return parseFloat(p);
}

function hue(part: string): number {
	const p = part.trim().toLowerCase();
	let h = parseFloat(p);
	if (p.endsWith('turn')) h *= 360;
	else if (p.endsWith('rad')) h = (h * 180) / Math.PI;
	return ((h % 360) + 360) % 360;
}

export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
	const c = (1 - Math.abs(2 * l - 1)) * s;
	const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
	const m = l - c / 2;
	const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
	return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
	const rn = r / 255;
	const gn = g / 255;
	const bn = b / 255;
	const max = Math.max(rn, gn, bn);
	const min = Math.min(rn, gn, bn);
	const l = (max + min) / 2;
	if (max === min) return [0, 0, l];
	const d = max - min;
	const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
	let h = max === rn ? (gn - bn) / d + (gn < bn ? 6 : 0) : max === gn ? (bn - rn) / d + 2 : (rn - gn) / d + 4;
	h *= 60;
	return [h, s, l];
}

/** Parses hex, rgb(), rgba(), hsl() and hsla(), with commas or spaces. Gives null for anything else. */
export function parseColor(input: unknown): Rgba | null {
	if (typeof input !== 'string') return null;
	const s = input.replace(/^\uFEFF/, '').trim().toLowerCase();
	if (/nan/.test(s)) return null;
	const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(s);
	if (hex) {
		let h = hex[1]!;
		if (h.length <= 4) h = h.split('').map((c) => c + c).join('');
		const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
		return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? Math.round((n(6) / 255) * 1000) / 1000 : 1 };
	}
	const fn = /^(rgba?|hsla?)\(([^()]*)\)$/.exec(s);
	if (!fn) return null;
	const parts = fn[2]!.replace(/\//g, ' / ').split(/[\s,]+/).filter((p) => p && p !== '/');
	if (parts.length !== 3 && parts.length !== 4) return null;
	if (!parts.every((p) => /^-?(?:\d+\.?\d*|\.\d+)(%|deg|turn|rad)?$/.test(p))) return null;
	const a = parts[3] !== undefined ? clamp(num(parts[3], 1), 0, 1) : 1;
	if (!Number.isFinite(a)) return null;
	if (fn[1]!.startsWith('rgb')) {
		const [r, g, b] = parts.slice(0, 3).map((p) => clamp(num(p, 255), 0, 255)) as [number, number, number];
		if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return null;
		return { r, g, b, a };
	}
	const h = hue(parts[0]!);
	const sat = clamp(parseFloat(parts[1]!) / 100, 0, 1);
	const lig = clamp(parseFloat(parts[2]!) / 100, 0, 1);
	if (!Number.isFinite(h) || !Number.isFinite(sat) || !Number.isFinite(lig)) return null;
	const [r, g, b] = hslToRgb(h, sat, lig);
	return { r, g, b, a };
}

function r2(n: number): number {
	return Math.round(n * 100) / 100;
}

function hex2(n: number): string {
	return Math.round(clamp(n, 0, 255)).toString(16).padStart(2, '0');
}

export function toHex(c: Rgba, opacity: boolean): string {
	const base = `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}`;
	return opacity && c.a < 1 ? base + hex2(c.a * 255) : base;
}

/** True for a value such as var(--text-accent). Passed through as is for hex, rgb and hsl (issue 159 of Style Settings). */
export function isVarRef(v: string): boolean {
	if (typeof v !== 'string') return false;
	return /^var\(--[A-Za-z0-9_-]+(\s*,[^;{}<>]*)?\)$/.test(v.trim());
}

/** The custom properties of one color in one format. Null when the color cannot be read. */
export function colorVars(id: string, format: unknown, value: string, opacity: boolean): [string, string][] | null {
	const fmt: ColorFormat = (COLOR_FORMATS as readonly string[]).includes(format as string) ? (format as ColorFormat) : 'hex';
	if (isVarRef(value)) return fmt === 'hex' || fmt === 'rgb' || fmt === 'hsl' ? [[id, value.trim()]] : null;
	const c = parseColor(value);
	if (!c) return null;
	const [h, s, l] = rgbToHsl(c.r, c.g, c.b);
	const alpha = opacity ? c.a : 1;
	const R = Math.round(c.r);
	const G = Math.round(c.g);
	const B = Math.round(c.b);
	switch (fmt) {
		case 'hex':
			return [[id, toHex(c, opacity)]];
		case 'rgb':
			return [[id, alpha < 1 ? `rgba(${R}, ${G}, ${B}, ${alpha})` : `rgb(${R}, ${G}, ${B})`]];
		case 'rgb-values':
			return [[id, `${R}, ${G}, ${B}${opacity ? `, ${alpha}` : ''}`]];
		case 'rgb-split': {
			const out: [string, string][] = [
				[`${id}-r`, String(R)],
				[`${id}-g`, String(G)],
				[`${id}-b`, String(B)],
			];
			if (opacity) out.push([`${id}-a`, String(alpha)]);
			return out;
		}
		case 'hsl':
			return [[id, alpha < 1 ? `hsla(${r2(h)}, ${r2(s * 100)}%, ${r2(l * 100)}%, ${alpha})` : `hsl(${r2(h)}, ${r2(s * 100)}%, ${r2(l * 100)}%)`]];
		case 'hsl-values':
			return [[id, `${r2(h)}, ${r2(s * 100)}%, ${r2(l * 100)}%${opacity ? `, ${alpha}` : ''}`]];
		case 'hsl-split':
		case 'hsl-split-decimal': {
			const dec = fmt === 'hsl-split-decimal';
			const out: [string, string][] = [
				[`${id}-h`, String(r2(h))],
				[`${id}-s`, dec ? String(r2(s * 10000) / 10000) : `${r2(s * 100)}%`],
				[`${id}-l`, dec ? String(r2(l * 10000) / 10000) : `${r2(l * 100)}%`],
			];
			if (opacity) out.push([`${id}-a`, String(alpha)]);
			return out;
		}
	}
}

/** Removes text that could end a declaration or a rule. */
export function cleanText(v: string): string {
	if (typeof v !== 'string') return '';
	return v.replace(/^\uFEFF/, '').replace(/[;<>{}\\\r\n]/g, '');
}

/** The value of a variable-text or variable-select. With quotes, the value is put in single quotes; "" gives an empty value. */
export function textValue(v: string, quotes: boolean): string {
	const t = cleanText(v);
	if (!quotes) return t;
	if (t === '""') return '';
	return `'${t.replace(/'/g, "\\'")}'`;
}

/** The option values of a class-select (strings, or maps with label and value). */
export function selectOptions(s: CssSetting): { label: string; value: string }[] {
	const opts = Array.isArray(s.options) ? (s.options as unknown[]) : [];
	const out: { label: string; value: string }[] = [];
	for (const o of opts) {
		if (typeof o === 'string' || typeof o === 'number') out.push({ label: String(o), value: String(o) });
		else if (o && typeof o === 'object') {
			const v = (o as Record<string, unknown>).value;
			const l = (o as Record<string, unknown>).label;
			if (typeof v === 'string' || typeof v === 'number') out.push({ label: typeof l === 'string' ? l : String(v), value: String(v) });
		}
	}
	return out;
}

/** Every class that any class setting can put on body. The plugin removes these before it adds the new set. */
export function ownedClasses(sections: Section[]): string[] {
	const out = new Set<string>();
	for (const sec of sections)
		for (const s of sec.settings) {
			if (s.type === 'class-toggle' && safeName(s.id)) out.add(s.id);
			if (s.type === 'class-select') for (const o of selectOptions(s)) if (safeName(o.value)) out.add(o.value);
		}
	return [...out];
}

function isFiniteNumber(v: unknown): v is number {
	return typeof v === 'number' && Number.isFinite(v);
}

export interface ComputeOptions {
	dark: boolean;
	/** color-gradient is a Pro type. */
	pro: boolean;
}

function gradient(sec: Section, s: CssSetting, vars: Record<string, string>): void {
	const from = typeof s.from === 'string' ? s.from : '';
	const to = typeof s.to === 'string' ? s.to : '';
	const step = Number(s.step);
	const rawPad = Number(s.pad);
	const pad = Number.isInteger(rawPad) && rawPad >= 0 ? Math.min(rawPad, 6) : 0;
	const fmt = s.format === 'rgb' || s.format === 'hsl' ? s.format : 'hex';
	const fromVal = vars[from];
	const toVal = vars[to] ?? sec.settings.find((x) => x.id === to)?.default;
	const a = parseColor(fromVal ?? sec.settings.find((x) => x.id === from)?.default);
	const b = parseColor(toVal);
	if (!a || !b || !Number.isFinite(step) || !(step > 0) || !safeName(s.id)) return;
	for (let i = 0; i <= 100; i += step) {
		const t = i / 100;
		const c: Rgba = { r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t, a: a.a + (b.a - a.a) * t };
		const out = colorVars(`${s.id}-${String(i).padStart(pad, '0')}`, fmt, toHex(c, true), c.a < 1);
		for (const [k, v] of out ?? []) vars[k] = v;
	}
}

/**
 * Computes the custom properties and body classes. Like Style Settings, a variable is set only when a value
 * is saved; the theme CSS keeps its own default. Class settings use their default when nothing is saved.
 */
export function compute(sections: Section[], values: Values, opts: ComputeOptions): Applied {
	const vars: Record<string, string> = {};
	const classes = new Set<string>();
	const problems: string[] = [];
	const safeSections: Section[] = Array.isArray(sections) ? sections : [];
	const safeValues: Values = values && typeof values === 'object' && !Array.isArray(values) ? values : {};
	for (const sec of safeSections) {
		if (!sec || !Array.isArray(sec.settings)) continue;
		for (const s of sec.settings) {
			const k = key(sec.id, s.id);
			const v = safeValues[k];
			const has = v !== undefined && v !== null;
			switch (s.type) {
				case 'class-toggle': {
					if (!safeName(s.id)) break;
					if (has && typeof v !== 'boolean') {
						problems.push(k);
						if (s.default === true) classes.add(s.id);
						break;
					}
					if (has ? v === true : s.default === true) classes.add(s.id);
					break;
				}
				case 'class-select': {
					const opts = selectOptions(s).map((o) => o.value);
					let cur: unknown = has ? v : s.default;
					if (has && (typeof v !== 'string' || (v !== 'none' && !opts.includes(v)))) {
						problems.push(k);
						cur = s.default;
					}
					if (typeof cur === 'string' && cur !== 'none' && safeName(cur) && opts.includes(cur)) classes.add(cur);
					break;
				}
				case 'variable-number':
				case 'variable-number-slider': {
					if (!has || !safeName(s.id)) break;
					const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
					if (!isFiniteNumber(n)) {
						problems.push(k);
						break;
					}
					const fmt = typeof s.format === 'string' ? cleanText(s.format) : '';
					vars[s.id] = `${n}${fmt}`;
					break;
				}
				case 'variable-text':
				case 'variable-select': {
					if (!has || !safeName(s.id)) break;
					if (typeof v !== 'string' && typeof v !== 'number') {
						problems.push(k);
						break;
					}
					vars[s.id] = textValue(String(v), s.quotes === true);
					break;
				}
				case 'variable-color': {
					if (!has || !safeName(s.id)) break;
					const out = typeof v === 'string' ? colorVars(s.id, s.format, v, s.opacity === true) : null;
					if (!out) {
						problems.push(k);
						break;
					}
					for (const [name, val] of out) vars[name] = val;
					for (const alt of altFormats(s)) for (const [name, val] of colorVars(alt.id, alt.format, v as string, s.opacity === true) ?? []) vars[name] = val;
					break;
				}
				case 'variable-themed-color': {
					if (!safeName(s.id)) break;
					const mk = key(sec.id, s.id, opts.dark ? 'dark' : 'light');
					const tv = safeValues[mk];
					if (tv === undefined || tv === null) break;
					const out = typeof tv === 'string' ? colorVars(s.id, s.format, tv, s.opacity === true) : null;
					if (!out) {
						problems.push(mk);
						break;
					}
					for (const [name, val] of out) vars[name] = val;
					for (const alt of altFormats(s)) for (const [name, val] of colorVars(alt.id, alt.format, tv as string, s.opacity === true) ?? []) vars[name] = val;
					break;
				}
				default:
					break;
			}
		}
		if (opts.pro) for (const s of sec.settings) if (s.type === 'color-gradient') gradient(sec, s, vars);
	}
	return { vars, classes: [...classes], problems };
}

function altFormats(s: CssSetting): { id: string; format: string }[] {
	const raw = s['alt-format'];
	if (!Array.isArray(raw)) return [];
	const out: { id: string; format: string }[] = [];
	for (const a of raw as unknown[]) {
		if (a && typeof a === 'object') {
			const id = (a as Record<string, unknown>).id;
			const format = (a as Record<string, unknown>).format;
			if (safeName(id) && typeof format === 'string') out.push({ id, format });
		}
	}
	return out;
}

/** The value that a setting shows now: the saved value, else its default. */
export function shown(values: Values, sectionId: string, s: CssSetting, mode?: 'light' | 'dark'): unknown {
	const v = values[key(sectionId, s.id, mode)];
	if (v !== undefined && v !== null) return v;
	if (mode) return s[`default-${mode}`];
	return s.default;
}

/** True when the setting has a saved value (any mode). */
export function isChanged(values: Values, sectionId: string, s: CssSetting): boolean {
	const k = key(sectionId, s.id);
	return values[k] !== undefined || values[`${k}@@light`] !== undefined || values[`${k}@@dark`] !== undefined;
}
