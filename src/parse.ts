// Reads the /* @settings */ blocks of theme, snippet and plugin CSS, in the format of Style Settings.
// Pure: CSS text in, sections and error rows out. The YAML parser comes from the caller (parseYaml of obsidian).

/** The block pattern of Style Settings (src/Utils.ts line 5). A new RegExp is made for each sheet. */
export const SETTINGS_SOURCE = String.raw`\/\*!?\s*@settings[\r\n]+?([\s\S]+?)\*\/`;

export type YamlParser = (text: string) => unknown;

export const SETTING_TYPES = [
	'heading',
	'info-text',
	'class-toggle',
	'class-select',
	'variable-text',
	'variable-number',
	'variable-number-slider',
	'variable-select',
	'variable-color',
	'variable-themed-color',
	'color-gradient',
] as const;
export type SettingType = (typeof SETTING_TYPES)[number];

/** One setting as written in the YAML. Extra keys stay in place. */
export interface CssSetting {
	id: string;
	type: SettingType;
	title: string;
	description?: string;
	[key: string]: unknown;
}

export interface Section {
	id: string;
	name: string;
	collapsed: boolean;
	/** Where the block came from: a sheet href, a snippet name or "style element N". */
	source: string;
	settings: CssSetting[];
}

export interface ParseError {
	source: string;
	name: string;
	error: string;
}

export interface ParseResult {
	sections: Section[];
	errors: ParseError[];
}

export interface Sheet {
	source: string;
	text: string;
}

function isObj(v: unknown): v is Record<string, unknown> {
	return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** Gives the body of each @settings block in one sheet, in order. */
export function blocksOf(text: string): string[] {
	if (typeof text !== 'string' || !text) return [];
	const clean = text.replace(/^\uFEFF/, '');
	const re = new RegExp(SETTINGS_SOURCE, 'g');
	const out: string[] = [];
	let m: RegExpExecArray | null;
	while ((m = re.exec(clean)) !== null) out.push(m[1] ?? '');
	return out;
}

/** CRLF and CR become LF. Tabs become the indent of the block, as Style Settings does (detect-indent). */
export function normalizeYaml(body: string): string {
	if (typeof body !== 'string') return '';
	const lf = body.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
	const spaced = /^( +)\S/m.exec(lf);
	const indent = spaced?.[1] ?? '    ';
	return lf.replace(/\t/g, indent);
}

/** A short one-line text of a thrown value, with no colons, for an error row. */
function shortError(e: unknown): string {
	const raw = e instanceof Error ? e.message : String(e);
	const first = raw.split('\n')[0] ?? '';
	return first.replace(/:/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
}

function guessName(body: string): string {
	const m = /^name:\s*(.+)$/m.exec(body.replace(/\r/g, ''));
	return m?.[1]?.trim() || 'Unnamed block';
}

/** Checks one setting. Gives the setting, or a reason to skip it. */
export function checkSetting(raw: unknown): CssSetting | string {
	if (!isObj(raw)) return 'A setting is not a map. It is skipped.';
	const id = raw.id;
	const type = raw.type;
	if (typeof id !== 'string' || id.trim() === '') return 'A setting has no id. It is skipped.';
	if (typeof type !== 'string' || !(SETTING_TYPES as readonly string[]).includes(type)) {
		return `The setting ${id} has the unknown type ${String(type)}. It is skipped.`;
	}
	const title = typeof raw.title === 'string' ? raw.title : id;
	const out: CssSetting = { ...raw, id: id.trim(), type: type as SettingType, title };
	return out;
}

/** Parses one block body. Gives a section, or an error row. Never throws. */
export function parseBlock(body: string, source: string, yaml: YamlParser): { section: Section | null; errors: ParseError[] } {
	const name = guessName(body);
	let data: unknown;
	try {
		data = yaml(normalizeYaml(body));
	} catch (e) {
		return { section: null, errors: [{ source, name, error: `The YAML of this block has an error (${shortError(e)}). Other blocks still load.` }] };
	}
	if (!isObj(data)) return { section: null, errors: [{ source, name, error: 'This block is not a YAML map. Other blocks still load.' }] };
	const id = typeof data.id === 'string' ? data.id.trim() : '';
	const realName = typeof data.name === 'string' && data.name.trim() ? data.name.trim() : name;
	if (!id) return { section: null, errors: [{ source, name: realName, error: 'This block has no id. Other blocks still load.' }] };
	if (!Array.isArray(data.settings)) return { section: null, errors: [{ source, name: realName, error: 'This block has no settings list. Other blocks still load.' }] };
	const errors: ParseError[] = [];
	const settings: CssSetting[] = [];
	const seen = new Set<string>();
	for (const raw of data.settings as unknown[]) {
		if (raw === null || raw === undefined) continue;
		const s = checkSetting(raw);
		if (typeof s === 'string') {
			errors.push({ source, name: realName, error: s });
			continue;
		}
		if (seen.has(s.id)) {
			errors.push({ source, name: realName, error: `Two settings use the id ${s.id}. The second one is skipped.` });
			continue;
		}
		seen.add(s.id);
		settings.push(s);
	}
	return { section: { id, name: realName, collapsed: data.collapsed !== false, source, settings }, errors };
}

/** Parses all blocks of one sheet. One bad block gives one error row; the other blocks still load. */
export function parseSheet(sheet: Sheet, yaml: YamlParser): ParseResult {
	const sections: Section[] = [];
	const errors: ParseError[] = [];
	for (const body of blocksOf(sheet.text)) {
		const r = parseBlock(body, sheet.source, yaml);
		if (r.section) sections.push(r.section);
		errors.push(...r.errors);
	}
	return { sections, errors };
}

/**
 * Parses every sheet. Two blocks with one id become one section: the first block keeps its name,
 * and the second adds the settings that the first does not have. Saved values use the id, so both keep working.
 */
export function parseSheets(sheets: Sheet[], yaml: YamlParser): ParseResult {
	const byId = new Map<string, Section>();
	const errors: ParseError[] = [];
	if (!Array.isArray(sheets)) return { sections: [], errors };
	for (const sheet of sheets) {
		if (!sheet || typeof sheet.text !== 'string') continue;
		const r = parseSheet(sheet, yaml);
		errors.push(...r.errors);
		for (const sec of r.sections) {
			const first = byId.get(sec.id);
			if (!first) {
				byId.set(sec.id, { ...sec, settings: [...sec.settings] });
				continue;
			}
			const have = new Set(first.settings.map((s) => s.id));
			for (const s of sec.settings) {
				if (have.has(s.id)) errors.push({ source: sec.source, name: sec.name, error: `The id ${sec.id} is also used by ${first.name}. The setting ${s.id} is skipped.` });
				else {
					first.settings.push(s);
					have.add(s.id);
				}
			}
		}
	}
	return { sections: [...byId.values()], errors };
}

export interface TreeNode {
	setting: CssSetting;
	children: TreeNode[];
}

/** Heading level, 0 to 6. Level 0 and settings that are not headings sit under the nearest heading of a lower level. */
export function headingLevel(s: CssSetting): number {
	const l = Number(s.level);
	return Number.isInteger(l) && l >= 0 && l <= 6 ? l : 1;
}

/**
 * Nests the settings under their headings. A heading holds every later item up to the next heading
 * of the same or a higher rank (a lower or equal level number).
 */
export function buildTree(settings: CssSetting[]): TreeNode[] {
	const root: TreeNode[] = [];
	if (!Array.isArray(settings)) return root;
	const stack: { level: number; node: TreeNode }[] = [];
	for (const s of settings) {
		if (!s || typeof s !== 'object') continue;
		const node: TreeNode = { setting: s, children: [] };
		if (s.type === 'heading') {
			const level = headingLevel(s);
			while (stack.length > 0 && stack[stack.length - 1]!.level >= level) stack.pop();
			(stack.length > 0 ? stack[stack.length - 1]!.node.children : root).push(node);
			stack.push({ level, node });
		} else {
			(stack.length > 0 ? stack[stack.length - 1]!.node.children : root).push(node);
		}
	}
	return root;
}

/** Title in the language of the app (title.xx), else the plain title. */
export function localTitle(s: Record<string, unknown>, lang: string, key: 'title' | 'description' = 'title'): string | undefined {
	if (!s || typeof s !== 'object') return undefined;
	if (typeof lang === 'string' && lang.trim()) {
		const local = s[`${key}.${lang.trim()}`];
		if (typeof local === 'string' && local) return local;
	}
	const plain = s[key];
	return typeof plain === 'string' ? plain : undefined;
}
