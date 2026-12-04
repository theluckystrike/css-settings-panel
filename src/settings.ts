import { PluginSettingTab, Setting, getLanguage, type App, type SettingDefinition, type SettingDefinitionItem } from 'obsidian';
import { sponsorsSettingItems, proNoticeKind, renderProValueCard } from './license/github-obsidian';
import { PRO_UI, isPro, proNotice } from './pro';
import { buildTree, localTitle, type CssSetting, type Section, type TreeNode } from './parse';
import { isChanged, isVarRef, key, parseColor, selectOptions, shown, toHex } from './values';
import { deletePreset, renamePreset, savePreset } from './store';
import { ConfirmModal, TextModal } from './modals';
import type CssSettingsPanelPlugin from './main';

/** First sentences of the Pro notices. */
export const PRO_LEADS = {
	presets: 'Presets are a Pro feature.',
	json: 'JSON export and import are Pro features.',
	search: 'Search and the changed filter are Pro features.',
	undo: 'Undo is a Pro feature.',
	gradient: 'Color gradients are a Pro feature.',
} as const;

/** A color for the color picker. A var() value takes the current value of that variable. */
export function pickerHex(v: unknown, resolve: (name: string) => string): string {
	let s = typeof v === 'string' ? v.trim() : '';
	const ref = /^var\((--[A-Za-z0-9_-]+)/.exec(s);
	if (ref && isVarRef(s)) s = resolve(ref[1]!).trim();
	const c = parseColor(s);
	return c ? toHex(c, false) : '#000000';
}

/** True when a setting matches the search text. */
export function matches(s: CssSetting, q: string): boolean {
	const t = q.trim().toLowerCase();
	if (!t) return true;
	return [s.id, s.title, typeof s.description === 'string' ? s.description : ''].some((x) => x.toLowerCase().includes(t));
}

/** One row of the tab: a setting, the section it is in, and the heading keys above it. */
export interface Row {
	sec: Section;
	setting: CssSetting;
	/** Keys (sectionId@@headingId) of the headings above this row, outermost first. */
	parents: string[];
}

/** The rows of one section in order, each with the headings that hold it. */
export function rowsOf(sec: Section): Row[] {
	const out: Row[] = [];
	const walk = (nodes: TreeNode[], parents: string[]) => {
		for (const n of nodes) {
			out.push({ sec, setting: n.setting, parents });
			if (n.children.length > 0) walk(n.children, [...parents, key(sec.id, n.setting.id)]);
		}
	};
	walk(buildTree(sec.settings), []);
	return out;
}

export class CssSettingsPanelSettingTab extends PluginSettingTab {
	plugin: CssSettingsPanelPlugin;
	query = '';
	changedOnly = false;

	constructor(app: App, plugin: CssSettingsPanelPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	/** True when a section or heading is open. Sections follow the collapsed key of the block, headings too. */
	isOpen(k: string, fallback: boolean): boolean {
		const v = this.plugin.store.meta.open[k];
		return typeof v === 'boolean' ? v : fallback;
	}

	headingOpen(sec: Section, headingKey: string): boolean {
		const id = headingKey.slice(sec.id.length + 2);
		const h = sec.settings.find((s) => s.id === id);
		return this.isOpen(headingKey, h?.collapsed !== true);
	}

	/** True when the row shows now: its section and every heading above it are open, or a filter is on. */
	rowVisible(row: Row): boolean {
		if (this.filtering()) {
			const s = row.setting;
			if (s.type === 'heading' || s.type === 'info-text') return false;
			if (!matches(s, this.query) && !row.sec.name.toLowerCase().includes(this.query.trim().toLowerCase())) return false;
			return !this.changedOnly || isChanged(this.plugin.store.values, row.sec.id, s);
		}
		if (!this.isOpen(row.sec.id, !row.sec.collapsed)) return false;
		return row.parents.every((k) => this.headingOpen(row.sec, k));
	}

	filtering(): boolean {
		return this.query.trim() !== '' || this.changedOnly;
	}

	async setOpen(k: string, open: boolean): Promise<void> {
		this.plugin.store.meta.open = { ...this.plugin.store.meta.open, [k]: open };
		await this.plugin.saveStore();
		this.update();
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		const p = this.plugin;
		const lang = getLanguage();
		const items: SettingDefinitionItem[] = [];
		if (p.rivals.length > 0) {
			items.push({
				name: 'Nothing is applied now',
				desc: `${p.rivals.join(' and ')} is on. Two plugins that apply the same values can fight. Turn one of them off.`,
			});
		}
		items.push({
			type: 'group',
			heading: 'Values',
			items: [
				{
					name: 'Import values from style settings',
					desc: 'Adds the values of the style settings plugin that you did not set here. It asks before it replaces a value. It never changes the file of that plugin.',
					render: (s: Setting) => {
						s.addButton((b) => b.setButtonText('Import').onClick(() => void p.importFromStyleSettings()));
					},
				},
				{
					name: 'Search',
					desc: 'Find a setting by its name, or show only the settings that you changed.',
					searchable: false,
					render: (s: Setting) => this.fillSearch(s),
				},
			],
		});
		if (p.errors.length > 0) {
			items.push({
				type: 'group',
				heading: 'Blocks with problems',
				items: p.errors.map((e) => ({ name: e.name, desc: e.error })),
			});
		}
		if (p.sections.length === 0) {
			items.push({ name: 'No settings blocks found', desc: 'Turn on a theme or a snippet that has a settings block. The list updates by itself.' });
		}
		for (const sec of p.sections) {
			const rows: SettingDefinition[] = [
				{
					name: sec.name,
					searchable: false,
					render: (s: Setting) => this.fillSectionRow(s, sec),
				},
			];
			for (const row of rowsOf(sec)) {
				rows.push({
					name: localTitle(row.setting, lang) ?? row.setting.id,
					desc: localTitle(row.setting, lang, 'description') ?? '',
					aliases: [row.setting.id],
					visible: () => this.rowVisible(row),
					render: (s: Setting) => this.fillSetting(s, row, lang),
				});
			}
			items.push({ type: 'group', heading: sec.name, cls: 'csp-section', items: rows });
		}
		items.push({ type: 'group', heading: 'Presets', items: this.presetItems() });
		items.push({
			name: 'Pro catalog value',
			visible: () => !p.pro || proNoticeKind(p.pro) === 'pitch',
			render: (setting: Setting) => {
				setting.settingEl.empty();
				renderProValueCard(setting.settingEl, {
					pluginId: 'css-settings-panel',
					surface: 'settings',
					detail: PRO_UI.proSummary,
					proFeatures: [
						'Save, rename, and switch full CSS presets',
						'Export and import settings as JSON with undo history',
						'Live search, changed-only filter, and color gradients',
					],
				});
			},
		});
		if (p.pro) items.push(...sponsorsSettingItems(p.pro, PRO_UI));
		return items;
	}

	private fillSearch(s: Setting): void {
		s.addSearch((c) =>
			c.setValue(this.query).onChange((v) => {
				if (!isPro()) {
					if (v) proNotice(PRO_LEADS.search);
					return;
				}
				this.query = v;
				this.refreshDomState();
			}),
		);
		s.addToggle((t) =>
			t
				.setTooltip('Changed only')
				.setValue(this.changedOnly)
				.onChange((v) => {
					if (!isPro()) {
						if (v) {
							proNotice(PRO_LEADS.search);
							t.setValue(false);
						}
						return;
					}
					this.changedOnly = v;
					this.refreshDomState();
				}),
		);
	}

	private fillSectionRow(s: Setting, sec: Section): void {
		const open = this.isOpen(sec.id, !sec.collapsed);
		s.setName(open ? 'Hide settings' : 'Show settings');
		s.setDesc(`${sec.settings.filter((x) => x.type !== 'heading').length} settings in this block.`);
		s.addExtraButton((b) =>
			b
				.setIcon('rotate-ccw')
				.setTooltip('Reset this section')
				.onClick(() => this.plugin.confirmResetSection(sec.id, sec.name, () => this.update())),
		);
		s.addButton((b) => b.setButtonText(open ? 'Hide' : 'Show').onClick(() => void this.setOpen(sec.id, !open)));
	}

	fillSetting(setting: Setting, row: Row, lang: string): void {
		const p = this.plugin;
		const { sec, setting: s } = row;
		const v = p.store.values;
		const k = key(sec.id, s.id);
		const title = localTitle(s, lang) ?? s.id;
		const desc = localTitle(s, lang, 'description') ?? '';
		setting.setName(title);
		setting.setDesc(desc);
		if (row.parents.length > 0) setting.settingEl.addClass(`csp-depth-${Math.min(row.parents.length, 6)}`);
		if (p.problems.includes(k) || p.problems.includes(`${k}@@light`) || p.problems.includes(`${k}@@dark`)) setting.settingEl.addClass('csp-bad-value');
		switch (s.type) {
			case 'heading': {
				const open = this.headingOpen(sec, k);
				setting.settingEl.addClass('csp-heading');
				setting.addExtraButton((b) =>
					b
						.setIcon(open ? 'chevron-up' : 'chevron-down')
						.setTooltip(open ? 'Hide' : 'Show')
						.onClick(() => void this.setOpen(k, !open)),
				);
				return;
			}
			case 'info-text':
				return;
			case 'class-toggle':
				setting.addToggle((t) => t.setValue(shown(v, sec.id, s) === true).onChange((x) => void p.changeValue(k, x, title)));
				break;
			case 'class-select':
			case 'variable-select': {
				const opts = selectOptions(s);
				setting.addDropdown((d) => {
					if (s.type === 'class-select' && s.allowEmpty === true) d.addOption('none', 'None');
					for (const o of opts) d.addOption(o.value, o.label);
					const cur = shown(v, sec.id, s);
					d.setValue(typeof cur === 'string' || typeof cur === 'number' ? String(cur) : 'none');
					d.onChange((x) => void p.changeValue(k, x, title));
				});
				break;
			}
			case 'variable-text':
				setting.addText((t) => {
					const cur = shown(v, sec.id, s);
					t.setValue(typeof cur === 'string' || typeof cur === 'number' ? String(cur) : '');
					t.onChange((x) => void p.changeValue(k, x, title));
				});
				break;
			case 'variable-number':
				setting.addText((t) => {
					const cur = shown(v, sec.id, s);
					t.inputEl.type = 'number';
					t.setValue(typeof cur === 'number' || typeof cur === 'string' ? String(cur) : '');
					t.onChange((x) => {
						if (x.trim() === '') return;
						const n = Number(x);
						if (Number.isFinite(n)) void p.changeValue(k, n, title);
					});
				});
				break;
			case 'variable-number-slider': {
				const min = Number(s.min);
				const max = Number(s.max);
				const step = Number(s.step);
				setting.addSlider((sl) => {
					const cur = Number(shown(v, sec.id, s));
					sl.setLimits(Number.isFinite(min) ? min : 0, Number.isFinite(max) ? max : 100, Number.isFinite(step) && step > 0 ? step : 1)
						.setValue(Number.isFinite(cur) ? cur : 0)
						.onChange((x) => void p.changeValue(k, x, title));
				});
				break;
			}
			case 'variable-color':
				this.colorControls(setting, k, shown(v, sec.id, s), title);
				break;
			case 'variable-themed-color':
				setting.setDesc(`${desc}${desc ? ' ' : ''}Light mode first, then dark mode.`);
				this.colorControls(setting, `${k}@@light`, shown(v, sec.id, s, 'light'), `${title} light`);
				this.colorControls(setting, `${k}@@dark`, shown(v, sec.id, s, 'dark'), `${title} dark`);
				break;
			case 'color-gradient':
				setting.setDesc(isPro() ? 'This gradient follows the colors that it starts and ends with.' : PRO_LEADS.gradient);
				return;
			default:
				return;
		}
		setting.addExtraButton((b) =>
			b
				.setIcon('rotate-ccw')
				.setTooltip('Reset to default')
				.onClick(() => void p.resetOne(sec.id, s.id).then(() => this.update())),
		);
	}

	private colorControls(setting: Setting, k: string, cur: unknown, label: string): void {
		const p = this.plugin;
		const text = typeof cur === 'string' ? cur : '';
		setting.addColorPicker((c) =>
			c.setValue(pickerHex(text, (n) => getComputedStyle(activeDocument.body).getPropertyValue(n))).onChange((x) => void p.changeValue(k, x, label)),
		);
		setting.addText((t) =>
			t
				.setPlaceholder('Hex, rgb or hsl')
				.setValue(text)
				.onChange((x) => {
					const val = x.trim();
					if (!val) return;
					if (!parseColor(val) && !isVarRef(val)) return;
					void p.changeValue(k, val, label);
				}),
		);
	}

	private presetItems(): SettingDefinition[] {
		const p = this.plugin;
		const items: SettingDefinition[] = [
			{
				name: 'Save the current values as a preset',
				desc: 'A preset keeps a full set of values. Apply it later to switch looks.',
				render: (s: Setting) => {
					s.addButton((b) =>
						b.setButtonText('Save preset').onClick(() => {
							if (!isPro()) {
								proNotice(PRO_LEADS.presets);
								return;
							}
							new TextModal(this.app, 'Preset name', '', false, (name) => {
								if (!name.trim()) return;
								p.store.meta.presets = savePreset(p.store.meta.presets, name, p.store.values);
								void p.saveStore().then(() => this.update());
							}).open();
						}),
					);
				},
			},
		];
		for (const preset of p.store.meta.presets) {
			items.push({
				name: preset.name,
				desc: `${Object.keys(preset.values).length} values`,
				render: (s: Setting) => {
					s.addButton((b) =>
						b.setButtonText('Apply').onClick(() => {
							if (!isPro()) {
								proNotice(PRO_LEADS.presets);
								return;
							}
							p.confirmApplyPreset(preset.name, preset.values, () => this.update());
						}),
					);
					s.addExtraButton((b) =>
						b
							.setIcon('pencil')
							.setTooltip('Rename')
							.onClick(() => {
								if (!isPro()) {
									proNotice(PRO_LEADS.presets);
									return;
								}
								new TextModal(this.app, 'New preset name', preset.name, false, (name) => {
									p.store.meta.presets = renamePreset(p.store.meta.presets, preset.name, name);
									void p.saveStore().then(() => this.update());
								}).open();
							}),
					);
					s.addExtraButton((b) =>
						b
							.setIcon('trash')
							.setTooltip('Delete')
							.onClick(() => {
								new ConfirmModal(this.app, `Delete the preset ${preset.name}?`, 'Delete', () => {
									p.store.meta.presets = deletePreset(p.store.meta.presets, preset.name);
									void p.saveStore().then(() => this.update());
								}).open();
							}),
					);
				},
			});
		}
		return items;
	}
}
