import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseYaml } from 'obsidian';
import { blocksOf, buildTree, checkSetting, localTitle, normalizeYaml, parseBlock, parseSheet, parseSheets } from '../src/parse';
import { rowsOf } from '../src/settings';

const fx = (n: string) => readFileSync(join(process.cwd(), 'tests', 'fixtures', n), 'utf8');
const yaml = (t: string) => parseYaml(t) as unknown;

describe('blocksOf', () => {
	it('finds two blocks and a /*! block in one sheet', () => {
		expect(blocksOf(fx('broken.css'))).toHaveLength(3);
	});
	it('is safe to call again (no shared lastIndex)', () => {
		const t = fx('broken.css');
		expect(blocksOf(t)).toHaveLength(3);
		expect(blocksOf(t)).toHaveLength(3);
	});
	it('ignores a plain comment', () => {
		expect(blocksOf('/* settings are here */ body{}')).toHaveLength(0);
	});
});

describe('parseSheet', () => {
	it('reads a Minimal-like block with nested headings', () => {
		const r = parseSheet({ source: 'minimal', text: fx('minimal-like.css') }, yaml);
		expect(r.errors).toEqual([]);
		expect(r.sections).toHaveLength(1);
		const s = r.sections[0]!;
		expect(s.id).toBe('minimal-like');
		expect(s.name).toBe('Minimal Like');
		expect(s.settings.map((x) => x.id)).toEqual(['interface', 'colors', 'accent', 'fonts', 'line-width', 'minimal-tab-text-color', 'img-grid']);
	});
	it('reads a CRLF file, and name keeps no trailing CR', () => {
		const r = parseSheet({ source: 'win', text: fx('crlf.css') }, yaml);
		expect(r.errors).toEqual([]);
		expect(r.sections[0]!.name).toBe('Windows Snippet');
		expect(r.sections[0]!.id).toBe('win-snippet');
		expect(r.sections[0]!.settings[0]!.id).toBe('win-color');
		expect(JSON.stringify(r.sections)).not.toContain('\\r');
	});
	it('reads a file with CR-only line ends and mixed line ends', () => {
		const cr = fx('crlf.css').replace(/\r\n/g, '\r');
		const r = parseSheet({ source: 'cr', text: cr }, yaml);
		expect(r.errors).toEqual([]);
		expect(r.sections[0]!.name).toBe('Windows Snippet');
		expect(r.sections[0]!.settings.map((s) => s.id)).toEqual(['win-color']);
		const mixed = fx('crlf.css').replace('title: Window color\r\n', 'title: Window color\r');
		expect(parseSheet({ source: 'mixed', text: mixed }, yaml).sections[0]!.settings[0]!.title).toBe('Window color');
	});
	it('normalizeYaml leaves no CR', () => {
		expect(normalizeYaml('a: 1\r\nb: 2\rc: 3')).toBe('a: 1\nb: 2\nc: 3');
	});
	it('one bad YAML block gives one error row, and the blocks after it still load', () => {
		const r = parseSheet({ source: 'broken', text: fx('broken.css') }, yaml);
		expect(r.sections.map((s) => s.id)).toEqual(['first-good', 'bang-block']);
		const yamlErrors = r.errors.filter((e) => e.error.includes('YAML'));
		expect(yamlErrors).toHaveLength(1);
		expect(yamlErrors[0]!.name).toBe('Broken');
	});
	it('an unknown setting type skips only that setting', () => {
		const r = parseSheet({ source: 'broken', text: fx('broken.css') }, yaml);
		const bang = r.sections.find((s) => s.id === 'bang-block')!;
		expect(bang.settings.map((s) => s.id)).toEqual(['bang-one', 'note']);
		expect(r.errors.some((e) => e.error.includes('unknown type variable-sparkle'))).toBe(true);
	});
	it('a slash star inside a description is kept', () => {
		const r = parseSheet({ source: 'broken', text: fx('broken.css') }, yaml);
		const note = r.sections.find((s) => s.id === 'bang-block')!.settings.find((s) => s.id === 'note')!;
		expect(note.description).toContain('/*');
	});
	it('error rows hold no colon from the YAML parser', () => {
		const r = parseSheet({ source: 'broken', text: fx('broken.css') }, yaml);
		for (const e of r.errors) expect(e.error).not.toContain(':');
	});
	it('a throwing YAML parser does not stop the other sheets', () => {
		let n = 0;
		const flaky = (t: string) => {
			n++;
			if (n === 1) throw new Error('boom: bad');
			return yaml(t);
		};
		const r = parseSheets(
			[
				{ source: 'a', text: fx('crlf.css') },
				{ source: 'b', text: fx('minimal-like.css') },
			],
			flaky,
		);
		expect(r.sections.map((s) => s.id)).toEqual(['minimal-like']);
		expect(r.errors).toHaveLength(1);
	});
	it('tabs become the indent of the block', () => {
		const body = 'name: Tabs\nid: tabs\nsettings:\n  -\n\t\tid: t1\n\t\ttitle: T\n\t\ttype: class-toggle';
		expect(normalizeYaml(body)).not.toContain('\t');
	});
	it('a block with no id or no list gives an error row', () => {
		expect(parseBlock('name: X\nsettings: []', 's', yaml).errors[0]!.error).toContain('no id');
		expect(parseBlock('name: X\nid: x', 's', yaml).errors[0]!.error).toContain('no settings list');
		expect(parseBlock('- a\n- b', 's', yaml).errors[0]!.error).toContain('not a YAML map');
	});
});

describe('two blocks with one id', () => {
	it('merge into one section, the first wins on a shared setting id', () => {
		const a = '/* @settings\nname: A\nid: same\nsettings:\n  - id: one\n    title: One\n    type: class-toggle\n*/';
		const b = '/* @settings\nname: B\nid: same\nsettings:\n  - id: one\n    title: Other\n    type: variable-text\n  - id: two\n    title: Two\n    type: class-toggle\n*/';
		const r = parseSheets(
			[
				{ source: 'a', text: a },
				{ source: 'b', text: b },
			],
			yaml,
		);
		expect(r.sections).toHaveLength(1);
		expect(r.sections[0]!.name).toBe('A');
		expect(r.sections[0]!.settings.map((s) => `${s.id}:${s.type}`)).toEqual(['one:class-toggle', 'two:class-toggle']);
		expect(r.errors).toHaveLength(1);
	});
	it('two settings with one id in one block keep the first', () => {
		const t = '/* @settings\nname: A\nid: dup\nsettings:\n  - id: x\n    title: X\n    type: class-toggle\n  - id: x\n    title: X2\n    type: variable-text\n*/';
		const r = parseSheet({ source: 's', text: t }, yaml);
		expect(r.sections[0]!.settings).toHaveLength(1);
		expect(r.sections[0]!.settings[0]!.type).toBe('class-toggle');
		expect(r.errors[0]!.error).toContain('Two settings use the id x');
	});
});

describe('checkSetting', () => {
	it('rejects a setting with no id or a bad type', () => {
		expect(typeof checkSetting({ type: 'class-toggle' })).toBe('string');
		expect(typeof checkSetting({ id: 'a', type: 7 })).toBe('string');
		expect(typeof checkSetting('text')).toBe('string');
	});
	it('uses the id as the title when there is none', () => {
		const s = checkSetting({ id: 'a', type: 'class-toggle' });
		expect(typeof s === 'object' && s.title).toBe('a');
	});
});

describe('buildTree and rowsOf', () => {
	const sec = parseSheet({ source: 'm', text: fx('minimal-like.css') }, yaml).sections[0]!;
	it('nests by level', () => {
		const tree = buildTree(sec.settings);
		expect(tree.map((n) => n.setting.id)).toEqual(['interface', 'fonts']);
		expect(tree[0]!.children.map((n) => n.setting.id)).toEqual(['colors']);
		expect(tree[0]!.children[0]!.children.map((n) => n.setting.id)).toEqual(['accent']);
		expect(tree[1]!.children.map((n) => n.setting.id)).toEqual(['line-width', 'minimal-tab-text-color', 'img-grid']);
	});
	it('a level-1 heading after a level-2 heading is not inside it', () => {
		const rows = rowsOf(sec);
		const fonts = rows.find((r) => r.setting.id === 'fonts')!;
		expect(fonts.parents).toEqual([]);
		const lw = rows.find((r) => r.setting.id === 'line-width')!;
		expect(lw.parents).toEqual(['minimal-like@@fonts']);
		const accent = rows.find((r) => r.setting.id === 'accent')!;
		expect(accent.parents).toEqual(['minimal-like@@interface', 'minimal-like@@colors']);
	});
	it('settings before any heading sit at the top', () => {
		const t = buildTree([
			{ id: 'a', type: 'class-toggle', title: 'A' },
			{ id: 'h', type: 'heading', title: 'H', level: 2 },
			{ id: 'b', type: 'class-toggle', title: 'B' },
		]);
		expect(t.map((n) => n.setting.id)).toEqual(['a', 'h']);
	});
});

describe('localTitle', () => {
	it('prefers title.xx', () => {
		expect(localTitle({ title: 'Color', 'title.de': 'Farbe' }, 'de')).toBe('Farbe');
		expect(localTitle({ title: 'Color' }, 'de')).toBe('Color');
		expect(localTitle({ description: 'D', 'description.fr': 'F' }, 'fr', 'description')).toBe('F');
	});
});

describe('R13 large blocks', () => {
	it('a block with 266 settings loads all of them', () => {
		const items = Array.from({ length: 266 }, (_, i) => `  - id: s${i}\n    title: S${i}\n    type: class-toggle`).join('\n');
		const r = parseSheet({ source: 'big', text: `/* @settings\nname: Big\nid: big\nsettings:\n${items}\n*/` }, yaml);
		expect(r.sections[0]!.settings).toHaveLength(266);
	});
});

describe('defensive parse edge cases', () => {
	it('handles UTF-8 BOM, CRLF, and null or invalid inputs without throwing', () => {
		const bomCss = '\uFEFF/* @settings\r\nname: BOM Theme\r\nid: bom\r\nsettings:\r\n  - id: wide\r\n    title: Wide\r\n    type: class-toggle\r\n*/';
		expect(blocksOf(bomCss)).toHaveLength(1);
		expect(blocksOf(null as unknown as string)).toEqual([]);
		expect(normalizeYaml('\uFEFFname: A\r\nid: a')).toBe('name: A\nid: a');
		expect(normalizeYaml(null as unknown as string)).toBe('');
		expect(parseSheets(null as unknown as [], yaml)).toEqual({ sections: [], errors: [] });
		expect(buildTree(null as unknown as [])).toEqual([]);
		expect(localTitle(null as unknown as Record<string, unknown>, 'de')).toBeUndefined();
		expect(localTitle({ title: 'Fallback' }, '   ')).toBe('Fallback');
	});
});
