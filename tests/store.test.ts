import { describe, expect, it } from 'vitest';
import {
	META_KEY,
	MAX_UNDO,
	conflicts,
	deletePreset,
	exportJson,
	loadStore,
	mergeImport,
	parseImport,
	pushUndo,
	renamePreset,
	resetSection,
	resetSetting,
	savePreset,
	setValue,
	toData,
} from '../src/store';

describe('loadStore (default settings path)', () => {
	it('gives empty defaults for a missing, null or broken data.json', () => {
		for (const raw of [undefined, null, [], 'junk', 7, { [META_KEY]: 5 }, { [META_KEY]: { open: 'x', presets: 'y' } }]) {
			const s = loadStore(raw);
			expect(s.values).toEqual({});
			expect(s.meta).toEqual({ open: {}, presets: [] });
		}
	});
	it('reads a Style Settings data.json as is', () => {
		const raw = { 'minimal-style@@tab-text': true, 'minimal-style@@accent@@dark': '#ff0000', 'other@@w': 4 };
		expect(loadStore(raw).values).toEqual(raw);
	});
	it('keeps values of sections that are not loaded now (prunes nothing)', () => {
		const raw = { 'off-snippet@@x': 1, 'off-snippet@@y': 'z' };
		expect(toData(loadStore(raw))).toMatchObject(raw);
	});
	it('keeps a value of the wrong type in the file', () => {
		const raw = { 'a@@b': { weird: true } };
		expect(toData(loadStore(raw))['a@@b']).toEqual({ weird: true });
	});
	it('writes flat keys plus the reserved key, round trip', () => {
		const s = loadStore({ 'a@@b': 1, [META_KEY]: { open: { a: true }, presets: [{ name: 'P', values: { 'a@@b': 2 } }] } });
		const d = toData(s);
		expect(d['a@@b']).toBe(1);
		expect(loadStore(JSON.parse(JSON.stringify(d)))).toEqual(s);
	});
});

describe('mergeImport', () => {
	const mine = { 'a@@x': 1, 'a@@y': 'mine' };
	const theirs = { 'a@@y': 'theirs', 'a@@z': true, 'b@@q': '#fff', 'not-a-key': 1 };
	it('by default adds only missing keys and keeps the user values', () => {
		const r = mergeImport(mine, theirs, false);
		expect(r.values).toEqual({ 'a@@x': 1, 'a@@y': 'mine', 'a@@z': true, 'b@@q': '#fff' });
		expect(r.added).toBe(2);
		expect(r.replaced).toBe(0);
		expect(conflicts(mine, theirs)).toBe(1);
	});
	it('with overwrite replaces values and keeps keys that the import does not have', () => {
		const r = mergeImport(mine, theirs, true);
		expect(r.values['a@@y']).toBe('theirs');
		expect(r.values['a@@x']).toBe(1);
		expect(r.replaced).toBe(1);
	});
	it('does not change the input objects', () => {
		const a = { ...mine };
		const b = { ...theirs };
		mergeImport(a, b, true);
		expect(a).toEqual(mine);
		expect(b).toEqual(theirs);
	});
	it('skips values that are not strings, numbers or booleans', () => {
		expect(mergeImport({}, { 'a@@b': { x: 1 }, 'a@@c': null }, false).values).toEqual({});
	});
});

describe('reset', () => {
	const v = { 'one@@size': 1, 'one@@size@@light': '#fff', 'one@@size@@dark': '#000', 'one@@other': 2, 'two@@size': 3, 'one-b@@size': 4 };
	it('resetSetting removes the key and its light and dark keys only', () => {
		expect(resetSetting(v, 'one', 'size')).toEqual({ 'one@@other': 2, 'two@@size': 3, 'one-b@@size': 4 });
	});
	it('resetSection keeps a setting with the same id in another section', () => {
		expect(resetSection(v, 'one')).toEqual({ 'two@@size': 3, 'one-b@@size': 4 });
	});
	it('setValue with undefined removes the key', () => {
		expect(setValue({ 'a@@b': 1 }, 'a@@b', undefined)).toEqual({});
	});
});

describe('undo, presets, export', () => {
	it('keeps the newest 10 undo states', () => {
		let list: { values: Record<string, unknown>; label: string }[] = [];
		for (let i = 0; i < 15; i++) list = pushUndo(list, { values: { 'a@@n': i }, label: String(i) });
		expect(list).toHaveLength(MAX_UNDO);
		expect(list[0]!.label).toBe('5');
	});
	it('saves, renames and deletes presets', () => {
		let p = savePreset([], ' Dark ', { 'a@@b': 1 });
		p = savePreset(p, 'Dark', { 'a@@b': 2 });
		expect(p).toEqual([{ name: 'Dark', values: { 'a@@b': 2 } }]);
		p = savePreset(p, 'Light', {});
		expect(renamePreset(p, 'Dark', 'Light')).toEqual(p);
		p = renamePreset(p, 'Dark', 'Night');
		expect(p.map((x) => x.name)).toEqual(['Night', 'Light']);
		expect(deletePreset(p, 'Night').map((x) => x.name)).toEqual(['Light']);
	});
	it('a preset keeps a copy, not a reference', () => {
		const v = { 'a@@b': 1 };
		const p = savePreset([], 'P', v);
		v['a@@b'] = 9;
		expect(p[0]!.values['a@@b']).toBe(1);
	});
	it('export and import round trip', () => {
		const v = { 'b@@x': 1, 'a@@y': 'z', 'a@@bad': { o: 1 } };
		const text = exportJson(v);
		expect(parseImport(text)).toEqual({ 'a@@y': 'z', 'b@@x': 1 });
		expect(parseImport('[1]')).toBeNull();
		expect(parseImport('not json')).toBeNull();
	});
});

describe('R05 falsy saved values', () => {
	it('keeps false, 0 and empty text on load and save', () => {
		const raw = { 'a@@tog': false, 'a@@n': 0, 'a@@t': '' };
		expect(loadStore(raw).values).toEqual(raw);
		expect(toData(loadStore(raw))).toMatchObject(raw);
	});
});

describe('defensive store edge cases', () => {
	it('parses UTF-8 BOM JSON imports and guards null/non-object inputs', () => {
		expect(parseImport('\uFEFF{"a@@b": 42}')).toEqual({ 'a@@b': 42 });
		expect(parseImport(null as unknown as string)).toBeNull();
		expect(exportJson(null as unknown as Record<string, unknown>)).toBe('{}');
		expect(mergeImport(null as unknown as Record<string, unknown>, { 'a@@b': 1 }, false).values).toEqual({ 'a@@b': 1 });
		expect(conflicts(null as unknown as Record<string, unknown>, { 'a@@b': 1 })).toBe(0);
		expect(savePreset(null as unknown as [], 'P', { 'a@@b': 1 })).toEqual([{ name: 'P', values: { 'a@@b': 1 } }]);
		expect(savePreset([], null as unknown as string, {})).toEqual([]);
		expect(renamePreset(null as unknown as [], 'A', 'B')).toEqual([]);
		expect(deletePreset(null as unknown as [], 'A')).toEqual([]);
	});
});
