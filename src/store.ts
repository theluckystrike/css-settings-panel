// The saved data. data.json has the flat layout of Style Settings (sectionId@@settingId keys), so a user can
// copy values both ways. The plugin keeps its own state under the reserved key "@@panel"; Style Settings skips it.
// Pure. Nothing here prunes a value: a block that is off today can come back tomorrow.
import type { Values } from './values';

export const META_KEY = '@@panel';
export const STYLE_SETTINGS_ID = 'obsidian-style-settings';
export const MAX_PRESETS = 50;
export const MAX_UNDO = 10;

export interface Preset {
	name: string;
	values: Values;
}

export interface Meta {
	/** Section ids and heading keys (sectionId@@headingId) that are open. All start closed. */
	open: Record<string, boolean>;
	presets: Preset[];
}

export interface Store {
	values: Values;
	meta: Meta;
}

function isObj(v: unknown): v is Record<string, unknown> {
	return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** A value that Style Settings can save. Other values are kept in the file but not used. */
export function isSettingValue(v: unknown): v is string | number | boolean {
	return typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v));
}

export function emptyStore(): Store {
	return { values: {}, meta: { open: {}, presets: [] } };
}

function cleanValues(raw: unknown): Values {
	const out: Values = {};
	if (!isObj(raw)) return out;
	for (const [k, v] of Object.entries(raw)) if (k.includes('@@') && k !== META_KEY && v !== undefined) out[k] = v;
	return out;
}

/** Reads data.json. A missing, null, broken or partial file gives the defaults. Never throws. */
export function loadStore(raw: unknown): Store {
	const store = emptyStore();
	if (!isObj(raw)) return store;
	store.values = cleanValues(raw);
	const meta = raw[META_KEY];
	if (isObj(meta)) {
		if (isObj(meta.open)) for (const [k, v] of Object.entries(meta.open)) if (typeof v === 'boolean') store.meta.open[k] = v;
		if (Array.isArray(meta.presets)) {
			for (const p of meta.presets as unknown[]) {
				if (isObj(p) && typeof p.name === 'string' && p.name.trim() && isObj(p.values)) store.meta.presets.push({ name: p.name.trim().slice(0, 80), values: cleanValues(p.values) });
				if (store.meta.presets.length >= MAX_PRESETS) break;
			}
		}
	}
	return store;
}

/** The object that saveData writes. */
export function toData(store: Store): Record<string, unknown> {
	return { ...store.values, [META_KEY]: { open: store.meta.open, presets: store.meta.presets } };
}

export interface MergeResult {
	values: Values;
	added: number;
	replaced: number;
	same: number;
}

/**
 * Merges imported values (a Style Settings data.json, or an export). By default only keys with no value
 * are added. With overwrite, imported values replace the saved ones. Keys that are not in the import stay.
 */
export function mergeImport(current: Values, imported: unknown, overwrite: boolean): MergeResult {
	const out: Values = isObj(current) ? { ...current } : {};
	let added = 0;
	let replaced = 0;
	let same = 0;
	for (const [k, v] of Object.entries(cleanValues(imported))) {
		if (!isSettingValue(v)) continue;
		if (!(k in out) || out[k] === undefined) {
			out[k] = v;
			added++;
		} else if (out[k] === v) same++;
		else if (overwrite) {
			out[k] = v;
			replaced++;
		}
	}
	return { values: out, added, replaced, same };
}

/** Counts the imported keys that would replace a different saved value. */
export function conflicts(current: Values, imported: unknown): number {
	const base = isObj(current) ? current : {};
	let n = 0;
	for (const [k, v] of Object.entries(cleanValues(imported))) if (isSettingValue(v) && k in base && base[k] !== v) n++;
	return n;
}

/** Removes the value of one setting: its key and its light and dark keys. Other sections keep their values. */
export function resetSetting(values: Values, sectionId: string, settingId: string): Values {
	const out: Values = { ...values };
	const k = `${sectionId}@@${settingId}`;
	delete out[k];
	delete out[`${k}@@light`];
	delete out[`${k}@@dark`];
	return out;
}

/** Removes every value of one section, and nothing of other sections. */
export function resetSection(values: Values, sectionId: string): Values {
	const out: Values = {};
	for (const [k, v] of Object.entries(values)) if (k.split('@@')[0] !== sectionId) out[k] = v;
	return out;
}

/** Sets one value. Undefined removes it. */
export function setValue(values: Values, k: string, v: unknown): Values {
	const out: Values = { ...values };
	if (v === undefined) delete out[k];
	else out[k] = v;
	return out;
}

export interface UndoEntry {
	values: Values;
	label: string;
}

/** Adds a state to the undo list, and keeps the newest MAX_UNDO. */
export function pushUndo(list: UndoEntry[], entry: UndoEntry): UndoEntry[] {
	return [...list, entry].slice(-MAX_UNDO);
}

/** Saves a preset. A preset with the same name is replaced. */
export function savePreset(presets: Preset[], name: string, values: Values): Preset[] {
	const list = Array.isArray(presets) ? presets : [];
	if (typeof name !== 'string') return list;
	const n = name.trim().slice(0, 80);
	if (!n) return list;
	const rest = list.filter((p) => p.name !== n);
	return [...rest, { name: n, values: isObj(values) ? { ...values } : {} }].slice(-MAX_PRESETS);
}

export function renamePreset(presets: Preset[], from: string, to: string): Preset[] {
	const list = Array.isArray(presets) ? presets : [];
	if (typeof from !== 'string' || typeof to !== 'string') return list;
	const n = to.trim().slice(0, 80);
	if (!n || list.some((p) => p.name === n)) return list;
	return list.map((p) => (p.name === from ? { ...p, name: n } : p));
}

export function deletePreset(presets: Preset[], name: string): Preset[] {
	if (!Array.isArray(presets)) return [];
	return presets.filter((p) => p.name !== name);
}

/** The JSON text of an export. Values only. */
export function exportJson(values: Values): string {
	const out: Values = {};
	if (isObj(values)) {
		for (const k of Object.keys(values).sort()) if (isSettingValue(values[k])) out[k] = values[k];
	}
	return JSON.stringify(out, null, 2);
}

/** Parses import text. Gives null when it is not a JSON map. */
export function parseImport(text: string): Record<string, unknown> | null {
	if (typeof text !== 'string') return null;
	try {
		const v = JSON.parse(text.replace(/^\uFEFF/, '')) as unknown;
		return isObj(v) ? v : null;
	} catch {
		return null;
	}
}
