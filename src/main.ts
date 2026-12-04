import { Notice, Plugin, parseYaml } from 'obsidian';
import { ConfirmModal, TextModal } from './modals';
import type { SponsorsManager } from './license/index';
import { createGitHubSponsors } from './license/github-obsidian';
import { SPONSORS, bindPro, isPro, proNotice, resetPro } from './pro';
import { collectSheets, enabledRivals } from './adapter';
import { parseSheets, type ParseError, type Section } from './parse';
import { compute, type Values } from './values';
import {
	STYLE_SETTINGS_ID,
	conflicts,
	emptyStore,
	exportJson,
	loadStore,
	mergeImport,
	parseImport,
	pushUndo,
	resetSection,
	resetSetting,
	setValue,
	toData,
	type Store,
	type UndoEntry,
} from './store';
import { CssSettingsPanelSettingTab, PRO_LEADS } from './settings';

/** How often to ask the license state whether a check is due. It sends a request only when signed in and due. */
const PRO_TICK_MS = 6 * 60 * 60 * 1000;
const PARSE_DELAY_MS = 100;
/** How often the conflict guard looks at the plugin list. Plugins can turn on with no css-change. */
export const RIVAL_CHECK_MS = 3000;
/** "1 value", "2 values". */
export function count(n: number, noun: string): string {
	return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

export const EXPORT_FILE = 'css-settings-panel-export.json';

export default class CssSettingsPanelPlugin extends Plugin {
	store: Store = emptyStore();
	sections: Section[] = [];
	errors: ParseError[] = [];
	/** Rival plugins that are on. When this is not empty, nothing is applied. */
	rivals: string[] = [];
	/** Keys whose saved value cannot be used now. */
	problems: string[] = [];
	undo: UndoEntry[] = [];
	pro: SponsorsManager | null = null;
	/** Custom properties and classes that this plugin put on body. */
	/** What this plugin put on the body of each window document. */
	readonly applied = new Map<Document, { vars: Set<string>; classes: Set<string> }>();
	private toggleCommands = new Set<string>();
	private parseTimer: number | null = null;
	private notedProblems = '';
	private notedRivals = '';
	settingTab: CssSettingsPanelSettingTab | null = null;
	/** Writes to the clipboard. Tests replace it. */
	copyText: (text: string) => Promise<void> = (text) => navigator.clipboard.writeText(text);

	async onload(): Promise<void> {
		await this.loadStore();
		const pro = createGitHubSponsors(this.app, this.manifest.id, SPONSORS, this);
		pro.init();
		this.pro = pro;
		bindPro(pro);
		this.register(pro.onChange(() => this.settingTab?.update()));
		this.registerInterval(window.setInterval(() => void pro.refresh(), PRO_TICK_MS));
		this.settingTab = new CssSettingsPanelSettingTab(this.app, this);
		this.addSettingTab(this.settingTab);

		this.registerEvent(this.app.workspace.on('css-change', () => this.scheduleParse()));
		this.registerEvent(this.app.workspace.on('layout-change', () => this.checkRivals()));
		this.registerInterval(window.setInterval(() => this.checkRivals(), RIVAL_CHECK_MS));
		this.registerEvent(
			this.app.workspace.on('window-open', (win) => {
				this.trackDoc(win.doc);
				this.apply();
			}),
		);
		this.registerEvent(this.app.workspace.on('window-close', (win) => this.forgetDoc(win.doc)));
		this.app.workspace.onLayoutReady(() => {
			this.app.workspace.iterateAllLeaves((leaf) => this.trackDoc(leaf.getContainer().doc));
			this.refresh();
		});

		this.addCommand({ id: 'import-style-settings', name: 'Import values from style settings', callback: () => void this.importFromStyleSettings() });
		this.addCommand({ id: 'reload-settings', name: 'Read the settings blocks again', callback: () => this.refresh() });
		this.addCommand({ id: 'undo-last-change', name: 'Undo the last value change', callback: () => this.proOnly(PRO_LEADS.undo, () => void this.undoLast()) });
		this.addCommand({ id: 'copy-values-json', name: 'Copy values as JSON', callback: () => this.proOnly(PRO_LEADS.json, () => void this.copyJson()) });
		this.addCommand({ id: 'export-values-file', name: 'Export values to a vault file', callback: () => this.proOnly(PRO_LEADS.json, () => void this.exportFile()) });
		this.addCommand({ id: 'import-values-json', name: 'Import values from JSON text', callback: () => this.proOnly(PRO_LEADS.json, () => this.importJsonPrompt()) });
	}

	onunload(): void {
		if (this.parseTimer !== null) {
			window.clearTimeout(this.parseTimer);
			this.parseTimer = null;
		}
		this.clearApplied();
		this.applied.clear();
		this.toggleCommands.clear();
		this.sections = [];
		this.errors = [];
		this.rivals = [];
		this.problems = [];
		this.undo = [];
		this.pro = null;
		this.settingTab = null;
		resetPro();
	}

	/** Runs a Pro action, or shows the Pro notice. */
	proOnly(lead: string, action: () => void): void {
		if (!isPro()) {
			proNotice(lead);
			return;
		}
		action();
	}

	async loadStore(): Promise<void> {
		let raw: unknown = null;
		try {
			raw = await this.loadData();
		} catch {
			raw = null;
		}
		this.store = loadStore(raw);
	}

	async saveStore(): Promise<void> {
		await this.saveData(toData(this.store));
	}

	scheduleParse(): void {
		if (this.parseTimer !== null) window.clearTimeout(this.parseTimer);
		this.parseTimer = window.setTimeout(() => {
			this.parseTimer = null;
			this.refresh();
		}, PARSE_DELAY_MS);
	}

	/** The document of the main window. Never the focused popout. */
	mainDoc(): Document {
		return this.app.workspace.containerEl.doc;
	}

	/** Starts to track a window document. Only tracked documents are ever written. */
	trackDoc(doc: Document | null | undefined): void {
		if (!doc?.body || this.applied.has(doc)) return;
		this.applied.set(doc, { vars: new Set(), classes: new Set() });
	}

	/** Removes what this plugin put on one document and stops to track it. */
	forgetDoc(doc: Document): void {
		this.clearDoc(doc);
		this.applied.delete(doc);
	}

	/** Re-checks the conflict guard. Applies again only when the set of rival plugins changed. */
	checkRivals(): void {
		const now = (enabledRivals(this.app) ?? []).join(',');
		if (now !== this.rivals.join(',')) this.apply();
	}

	/** Reads every loaded sheet of the main window again, applies the values and redraws the tab. */
	refresh(): void {
		const r = parseSheets(collectSheets(this.mainDoc().styleSheets), parseYaml);
		this.sections = r.sections;
		this.errors = r.errors;
		this.apply();
		this.syncToggleCommands();
		this.settingTab?.update();
	}

	private clearDoc(doc: Document): void {
		const st = this.applied.get(doc);
		if (!st || !doc?.body) return;
		for (const v of st.vars) doc.body.style.removeProperty(`--${v}`);
		for (const c of st.classes) doc.body.removeClass(c);
		st.vars.clear();
		st.classes.clear();
	}

	/** Removes every custom property and class that this plugin added, in every tracked window. */
	clearApplied(): void {
		for (const doc of this.applied.keys()) this.clearDoc(doc);
	}

	/** Puts the values on the body of each tracked window. Old classes and properties that are no longer set are removed. */
	apply(): void {
		this.trackDoc(this.mainDoc());
		const rivals = enabledRivals(this.app) ?? [];
		this.rivals = rivals;
		if (rivals.length > 0) {
			this.clearApplied();
			const sig = rivals.join(',');
			if (this.notedRivals !== sig) {
				this.notedRivals = sig;
				new Notice(`CSS Settings Panel applies nothing while ${rivals.join(' and ')} is on. Turn one of them off.`);
			}
			return;
		}
		this.notedRivals = '';
		let problems: string[] = [];
		for (const [doc, st] of this.applied) {
			const body = doc.body;
			const out = compute(this.sections, this.store.values, { dark: body.hasClass('theme-dark'), pro: isPro() });
			for (const c of st.classes) if (!out.classes.includes(c)) body.removeClass(c);
			for (const c of out.classes) body.addClass(c);
			st.classes = new Set(out.classes);
			for (const v of st.vars) if (!(v in out.vars)) body.style.removeProperty(`--${v}`);
			const props: Record<string, string> = {};
			for (const [k, v] of Object.entries(out.vars)) props[`--${k}`] = v;
			body.setCssProps(props);
			st.vars = new Set(Object.keys(out.vars));
			if (doc === this.mainDoc()) problems = out.problems;
		}
		this.problems = problems;
		const sig = problems.join('|');
		if (sig && sig !== this.notedProblems) new Notice(`CSS Settings Panel skipped ${problems.length} saved values that it cannot read. The other settings still work.`);
		this.notedProblems = sig;
	}

	/** Adds a command for each class-toggle with addCommand true, and removes old ones. */
	syncToggleCommands(): void {
		const want = new Map<string, { sectionId: string; id: string; title: string }>();
		for (const sec of this.sections)
			for (const s of sec.settings)
				if (s.type === 'class-toggle' && s.addCommand === true) want.set(`toggle-${sec.id}-${s.id}`.replace(/[^A-Za-z0-9_-]/g, '-'), { sectionId: sec.id, id: s.id, title: s.title });
		for (const id of this.toggleCommands)
			if (!want.has(id)) {
				this.removeCommand(id);
				this.toggleCommands.delete(id);
			}
		for (const [id, t] of want) {
			if (this.toggleCommands.has(id)) continue;
			this.toggleCommands.add(id);
			this.addCommand({
				id,
				name: `Toggle ${t.title}`,
				callback: () => {
					const sec = this.sections.find((s) => s.id === t.sectionId);
					const s = sec?.settings.find((x) => x.id === t.id);
					if (!s) return;
					const k = `${t.sectionId}@@${t.id}`;
					const cur = this.store.values[k];
					const on = typeof cur === 'boolean' ? cur : s.default === true;
					void this.changeValue(k, !on, `Toggle ${t.title}`);
				},
			});
		}
	}

	/** Saves a new value map with one undo entry, then applies it. */
	async commit(values: Values, label: string): Promise<void> {
		this.undo = pushUndo(this.undo, { values: this.store.values, label });
		this.store = { ...this.store, values };
		await this.saveStore();
		this.apply();
	}

	changeValue(k: string, v: unknown, label: string): Promise<void> {
		return this.commit(setValue(this.store.values, k, v), label);
	}

	resetOne(sectionId: string, settingId: string): Promise<void> {
		return this.commit(resetSetting(this.store.values, sectionId, settingId), `Reset ${settingId}`);
	}

	/** Asks first, then removes every value of one section. A bulk reset never runs on one click. */
	confirmResetSection(sectionId: string, name: string, done?: () => void): void {
		const n = Object.keys(this.store.values).filter((k) => k.split('@@')[0] === sectionId).length;
		if (n === 0) {
			new Notice(`${name} has no saved values. Nothing changed.`);
			return;
		}
		new ConfirmModal(this.app, `Reset ${count(n, 'saved value')} of ${name} to the theme defaults?`, 'Reset', () => {
			void this.resetSectionValues(sectionId).then(() => done?.());
		}).open();
	}

	/** Asks first, then replaces all values with a preset. */
	confirmApplyPreset(name: string, values: Values, done?: () => void): void {
		new ConfirmModal(this.app, `Replace all ${count(Object.keys(this.store.values).length, 'saved value')} with the preset ${name}?`, 'Apply', () => {
			void this.commit({ ...values }, `Apply ${name}`).then(() => {
				new Notice(`The preset ${name} is applied.`);
				done?.();
			});
		}).open();
	}

	resetSectionValues(sectionId: string): Promise<void> {
		return this.commit(resetSection(this.store.values, sectionId), `Reset ${sectionId}`);
	}

	async undoLast(): Promise<boolean> {
		const last = this.undo[this.undo.length - 1];
		if (!last) {
			new Notice('There is no change to undo.');
			return false;
		}
		this.undo = this.undo.slice(0, -1);
		this.store = { ...this.store, values: last.values };
		await this.saveStore();
		this.apply();
		this.settingTab?.update();
		new Notice(`Undone. ${last.label}.`);
		return true;
	}

	styleSettingsPath(): string {
		return `${this.app.vault.configDir}/plugins/${STYLE_SETTINGS_ID}/data.json`;
	}

	/**
	 * Reads the data.json of Style Settings and adds the values that are not set here. It never writes that file.
	 * When some values differ, a confirm asks before they replace the values here.
	 */
	async importFromStyleSettings(): Promise<void> {
		const path = this.styleSettingsPath();
		const adapter = this.app.vault.adapter;
		if (!(await adapter.exists(path))) {
			new Notice('No style settings data was found. Nothing changed.');
			return;
		}
		const data = parseImport(await adapter.read(path));
		if (!data) {
			new Notice('The style settings data cannot be read. Nothing changed.');
			return;
		}
		await this.importValues(data);
	}

	/** Adds missing values, then asks before it replaces values that differ. */
	async importValues(data: Record<string, unknown>): Promise<void> {
		const r = mergeImport(this.store.values, data, false);
		const diff = conflicts(this.store.values, data);
		if (r.added > 0) await this.commit(r.values, 'Import');
		new Notice(`${count(r.added, 'value')} added. ${count(diff, 'value')} with a different value kept.`);
		if (diff > 0) {
			new ConfirmModal(this.app, `${count(diff, 'imported value')} ${diff === 1 ? 'differs' : 'differ'} from your values. Replace your values with the imported values?`, 'Replace', () => {
				const all = mergeImport(this.store.values, data, true);
				void this.commit(all.values, 'Import and replace').then(() => {
					new Notice(`${count(all.replaced, 'value')} replaced.`);
					this.settingTab?.update();
				});
			}).open();
		}
		this.settingTab?.update();
	}

	async copyJson(): Promise<void> {
		await this.copyText(exportJson(this.store.values));
		new Notice('The values are copied as JSON.');
	}

	async exportFile(): Promise<void> {
		const text = exportJson(this.store.values);
		const existing = this.app.vault.getFileByPath(EXPORT_FILE);
		if (existing) await this.app.vault.modify(existing, text);
		else await this.app.vault.create(EXPORT_FILE, text);
		new Notice(`The values are saved in ${EXPORT_FILE}.`);
	}

	importJsonPrompt(): void {
		new TextModal(this.app, 'Paste the JSON of an export', '', true, (text) => {
			const data = parseImport(text);
			if (!data) {
				new Notice('This text is not a JSON export. Nothing changed.');
				return;
			}
			void this.importValues(data);
		}).open();
	}
}
