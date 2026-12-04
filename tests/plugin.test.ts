import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from 'obsidian-test-mocks/obsidian';
import { parseYaml } from 'obsidian';
import CssSettingsPanelPlugin from '../src/main';
import { ConfirmModal } from '../src/modals';
import { bindPro, resetPro } from '../src/pro';
import { RIVALS, collectSheets, enabledRivals } from '../src/adapter';
import { RIVAL_CHECK_MS } from '../src/main';
import { parseSheets } from '../src/parse';
import { META_KEY } from '../src/store';
import manifest from '../manifest.json';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SS_PATH = '.obsidian/plugins/obsidian-style-settings/data.json';
const CSS = `/* @settings
name: Demo
id: demo
settings:
  - id: demo-wide
    title: Wide
    type: class-toggle
    addCommand: true
  - id: demo-accent
    title: Accent
    type: variable-color
    format: hex
  - id: demo-size
    title: Size
    type: variable-number
    format: px
  - id: demo-pick
    title: Pick
    type: class-select
    default: demo-a
    options: [demo-a, demo-b]
*/`;

async function setup(files: Record<string, string> = {}, data?: unknown) {
	const app = App.createConfigured__({ files });
	const plugin = new CssSettingsPanelPlugin(app as never, manifest as never);
	if (data !== undefined) (plugin as unknown as { data__: unknown }).data__ = data;
	await plugin.loadStore();
	plugin.sections = parseSheets([{ source: 't', text: CSS }], (t) => parseYaml(t) as unknown).sections;
	return { app, plugin };
}

function body(): HTMLElement {
	return activeDocument.body;
}

afterEach(() => {
	resetPro();
	vi.restoreAllMocks();
	for (const c of [...body().classList]) body().classList.remove(c);
	body().removeAttribute('style');
});

describe('default settings path', () => {
	it('loads with no data.json and applies only class defaults', async () => {
		const { plugin } = await setup();
		expect(plugin.store.values).toEqual({});
		plugin.apply();
		expect(body().classList.contains('demo-a')).toBe(true);
		expect(body().classList.contains('demo-wide')).toBe(false);
		expect(body().style.getPropertyValue('--demo-accent')).toBe('');
	});
	it('a null or broken data.json loads defaults', async () => {
		for (const data of [null, 'junk', [1, 2], { [META_KEY]: 'x' }]) {
			const { plugin } = await setup({}, data);
			expect(plugin.store.values).toEqual({});
			expect(() => plugin.apply()).not.toThrow();
		}
	});
	it('onload runs with zero configuration', async () => {
		const { plugin } = await setup();
		await plugin.onload();
		expect(plugin.store.values).toEqual({});
		plugin.onunload();
	});
});

describe('apply and unload', () => {
	it('sets the body class and the variable, and unload removes both', async () => {
		const { plugin } = await setup({}, { 'demo@@demo-wide': true, 'demo@@demo-accent': '#ff0000', 'demo@@demo-size': 3 });
		plugin.apply();
		expect(body().classList.contains('demo-wide')).toBe(true);
		expect(body().style.getPropertyValue('--demo-accent')).toBe('#ff0000');
		expect(body().style.getPropertyValue('--demo-size')).toBe('3px');
		plugin.onunload();
		expect(body().classList.contains('demo-wide')).toBe(false);
		expect(body().classList.contains('demo-a')).toBe(false);
		expect(body().style.getPropertyValue('--demo-accent')).toBe('');
		expect(body().style.getPropertyValue('--demo-size')).toBe('');
	});
	it('a class-select change removes the old class from body', async () => {
		const { plugin } = await setup();
		plugin.apply();
		await plugin.changeValue('demo@@demo-pick', 'demo-b', 'Pick');
		expect(body().classList.contains('demo-b')).toBe(true);
		expect(body().classList.contains('demo-a')).toBe(false);
	});
	it('a reset removes the variable from body', async () => {
		const { plugin } = await setup({}, { 'demo@@demo-accent': '#00ff00' });
		plugin.apply();
		await plugin.resetOne('demo', 'demo-accent');
		expect(body().style.getPropertyValue('--demo-accent')).toBe('');
	});
	it('one bad saved color skips only that setting', async () => {
		const { plugin } = await setup({}, { 'demo@@demo-accent': 'rgb(NaN,0,0)', 'demo@@demo-wide': true, 'demo@@demo-size': 2 });
		plugin.apply();
		expect(plugin.problems).toEqual(['demo@@demo-accent']);
		expect(body().classList.contains('demo-wide')).toBe(true);
		expect(body().style.getPropertyValue('--demo-size')).toBe('2px');
	});
	it('a sheet that is gone removes its classes and keeps its saved values', async () => {
		const { plugin } = await setup({}, { 'demo@@demo-wide': true });
		plugin.apply();
		plugin.sections = [];
		plugin.apply();
		expect(body().classList.contains('demo-wide')).toBe(false);
		await plugin.saveStore();
		expect(((plugin as unknown as { data__: Record<string, unknown> }).data__)['demo@@demo-wide']).toBe(true);
	});
});

describe('conflict guard', () => {
	it('applies nothing while Style Settings is on', async () => {
		const { app, plugin } = await setup({}, { 'demo@@demo-wide': true, 'demo@@demo-accent': '#ff0000' });
		plugin.apply();
		(app as unknown as { plugins: { enabledPlugins: Set<string> } }).plugins = { enabledPlugins: new Set(['obsidian-style-settings']) };
		plugin.apply();
		expect(plugin.rivals).toEqual(['obsidian-style-settings']);
		expect(body().classList.contains('demo-wide')).toBe(false);
		expect(body().style.getPropertyValue('--demo-accent')).toBe('');
	});
	it('a missing plugin list turns the guard off with no throw', async () => {
		const { app } = await setup();
		(app as unknown as { plugins: unknown }).plugins = undefined;
		expect(enabledRivals(app as never)).toBeNull();
	});
});

describe('import from Style Settings', () => {
	const theirs = JSON.stringify({ 'demo@@demo-accent': '#123456', 'demo@@demo-size': 9, 'gone@@x': 1 });
	it('adds missing values, keeps user values, asks before a replace, and never writes their file', async () => {
		const open = vi.spyOn(ConfirmModal.prototype, 'open').mockImplementation(() => undefined);
		const { app, plugin } = await setup({ [SS_PATH]: theirs }, { 'demo@@demo-accent': '#ffffff' });
		const write = vi.spyOn(app.vault.adapter, 'write');
		const remove = vi.spyOn(app.vault.adapter, 'remove');
		await plugin.importFromStyleSettings();
		expect(plugin.store.values).toEqual({ 'demo@@demo-accent': '#ffffff', 'demo@@demo-size': 9, 'gone@@x': 1 });
		expect(open).toHaveBeenCalledTimes(1);
		expect(await app.vault.adapter.read(SS_PATH)).toBe(theirs);
		expect(write.mock.calls.filter((c) => String(c[0]).includes('obsidian-style-settings'))).toEqual([]);
		expect(remove).not.toHaveBeenCalled();
	});
	it('no Style Settings file changes nothing', async () => {
		const { plugin } = await setup({}, { 'demo@@demo-size': 1 });
		await plugin.importFromStyleSettings();
		expect(plugin.store.values).toEqual({ 'demo@@demo-size': 1 });
	});
	it('a broken Style Settings file changes nothing', async () => {
		const { plugin } = await setup({ [SS_PATH]: '{not json' }, { 'demo@@demo-size': 1 });
		await plugin.importFromStyleSettings();
		expect(plugin.store.values).toEqual({ 'demo@@demo-size': 1 });
	});
});

describe('Pro gate', () => {
	it('a Pro action does not run with no license', async () => {
		const { plugin } = await setup();
		const run = vi.fn();
		plugin.proOnly('x', run);
		expect(run).not.toHaveBeenCalled();
	});
	it('a Pro action runs with a license', async () => {
		bindPro({ isPro: () => true, onChange: () => () => undefined } as never);
		const { plugin } = await setup();
		const run = vi.fn();
		plugin.proOnly('x', run);
		expect(run).toHaveBeenCalledTimes(1);
	});
	it('color-gradient values are not applied with no license', async () => {
		const { plugin } = await setup({}, { 'g@@from': '#000000', 'g@@to': '#ffffff' });
		plugin.sections = parseSheets(
			[{ source: 'g', text: '/* @settings\nname: G\nid: g\nsettings:\n  - {id: from, type: variable-color, format: hex}\n  - {id: to, type: variable-color, format: hex}\n  - {id: grad, type: color-gradient, from: from, to: to, step: 50, format: hex}\n*/' }],
			(t) => parseYaml(t) as unknown,
		).sections;
		plugin.apply();
		expect(body().style.getPropertyValue('--grad-50')).toBe('');
		bindPro({ isPro: () => true, onChange: () => () => undefined } as never);
		plugin.apply();
		expect(body().style.getPropertyValue('--grad-50')).toBe('#808080');
	});
});

describe('undo', () => {
	it('restores the value before the last change', async () => {
		const { plugin } = await setup();
		await plugin.changeValue('demo@@demo-size', 4, 'Size');
		await plugin.changeValue('demo@@demo-size', 8, 'Size');
		await plugin.undoLast();
		expect(plugin.store.values['demo@@demo-size']).toBe(4);
		await plugin.undoLast();
		expect(plugin.store.values).toEqual({});
		expect(await plugin.undoLast()).toBe(false);
	});
});

describe('toggle commands', () => {
	it('adds a command for addCommand true, and it flips the class', async () => {
		const { plugin } = await setup();
		const added: { id: string; callback?: () => unknown }[] = [];
		vi.spyOn(plugin, 'addCommand').mockImplementation((c) => {
			added.push(c as never);
			return c as never;
		});
		plugin.syncToggleCommands();
		expect(added.map((c) => c.id)).toEqual(['toggle-demo-demo-wide']);
		added[0]!.callback!();
		await new Promise((r) => setTimeout(r, 0));
		expect(plugin.store.values['demo@@demo-wide']).toBe(true);
	});
});

describe('collectSheets', () => {
	it('skips a sheet that throws and keeps the others', () => {
		const bad = {
			get ownerNode(): never {
				throw new DOMException('cross origin', 'SecurityError');
			},
		};
		const good = { href: null, ownerNode: { textContent: CSS, id: 'snippet-a' } };
		const plain = { href: null, ownerNode: { textContent: 'body{}' } };
		const out = collectSheets([bad as never, good, plain]);
		expect(out).toEqual([{ source: 'snippet-a', text: CSS }]);
	});
	it('handles a missing list', () => {
		expect(collectSheets(null)).toEqual([]);
	});
});

type Rivals = { plugins: { enabledPlugins: Set<string> } };
function setRivals(app: unknown, ids: string[]): void {
	(app as Rivals).plugins = { enabledPlugins: new Set(ids) };
}
function captureConfirm(): { yes: () => void; texts: string[]; opened: () => number } {
	const modals: { onYes: () => void; text: string }[] = [];
	vi.spyOn(ConfirmModal.prototype, 'open').mockImplementation(function (this: ConfirmModal) {
		modals.push(this as unknown as { onYes: () => void; text: string });
	});
	return { yes: () => modals[modals.length - 1]!.onYes(), texts: modals.map((m) => m.text), opened: () => modals.length };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('D3 bulk reset needs a confirm', () => {
	it('reset section opens a confirm and changes nothing before Reset', async () => {
		const c = captureConfirm();
		const { plugin } = await setup({}, { 'demo@@demo-size': 3, 'demo@@demo-wide': true, 'other@@x': 1 });
		plugin.confirmResetSection('demo', 'Demo');
		expect(c.opened()).toBe(1);
		expect(plugin.store.values).toEqual({ 'demo@@demo-size': 3, 'demo@@demo-wide': true, 'other@@x': 1 });
		c.yes();
		await flush();
		expect(plugin.store.values).toEqual({ 'other@@x': 1 });
	});
	it('a section with no saved values opens no confirm', async () => {
		const c = captureConfirm();
		const { plugin } = await setup({}, { 'other@@x': 1 });
		plugin.confirmResetSection('demo', 'Demo');
		expect(c.opened()).toBe(0);
		expect(plugin.store.values).toEqual({ 'other@@x': 1 });
	});
	it('apply preset opens a confirm and replaces values only after Apply', async () => {
		const c = captureConfirm();
		const { plugin } = await setup({}, { 'demo@@demo-size': 3 });
		plugin.confirmApplyPreset('P', { 'demo@@demo-size': 9 });
		expect(plugin.store.values).toEqual({ 'demo@@demo-size': 3 });
		c.yes();
		await flush();
		expect(plugin.store.values).toEqual({ 'demo@@demo-size': 9 });
	});
	it('the section reset button in the tab goes through the confirm', () => {
		const src = readFileSync(join(process.cwd(), 'src', 'settings.ts'), 'utf8');
		expect(src).toContain('confirmResetSection(');
		expect(src).not.toMatch(/resetSectionValues\(/);
	});
});

describe('D1 and D2 conflict guard follows plugin changes', () => {
	it('a rival turned on with no css-change removes all values and shows one notice', async () => {
		const { app, plugin } = await setup({}, { 'demo@@demo-wide': true, 'demo@@demo-accent': '#ff0000' });
		setRivals(app, []);
		plugin.apply();
		expect(body().classList.contains('demo-wide')).toBe(true);
		vi.spyOn(console, 'debug').mockImplementation(() => undefined);
		setRivals(app, ['obsidian-style-settings']);
		plugin.checkRivals();
		plugin.checkRivals();
		expect(body().classList.contains('demo-wide')).toBe(false);
		expect(body().style.getPropertyValue('--demo-accent')).toBe('');
		expect(plugin.rivals).toEqual(['obsidian-style-settings']);
		setRivals(app, []);
		plugin.checkRivals();
		expect(body().classList.contains('demo-wide')).toBe(true);
	});
	it('onload registers a plugin check every 2 to 5 seconds and on layout-change', async () => {
		const { app, plugin } = await setup();
		const intervals: number[] = [];
		const spy = vi.spyOn(window, 'setInterval').mockImplementation(((_f: () => void, ms?: number) => {
			intervals.push(ms ?? 0);
			return 1;
		}) as never);
		const events: string[] = [];
		const on = app.workspace.on.bind(app.workspace);
		vi.spyOn(app.workspace, 'on').mockImplementation(((name: string, cb: never) => {
			events.push(name);
			return on(name as never, cb);
		}) as never);
		await plugin.onload();
		spy.mockRestore();
		expect(RIVAL_CHECK_MS).toBeGreaterThanOrEqual(2000);
		expect(RIVAL_CHECK_MS).toBeLessThanOrEqual(5000);
		expect(intervals).toContain(RIVAL_CHECK_MS);
		expect(events).toEqual(expect.arrayContaining(['layout-change', 'window-open', 'window-close', 'css-change']));
		plugin.onunload();
	});
	it('style-tuner is a rival', async () => {
		expect(RIVALS).toContain('style-tuner');
		const { app } = await setup();
		setRivals(app, ['style-tuner']);
		expect(enabledRivals(app as never)).toEqual(['style-tuner']);
	});
});

describe('D4 popout windows', () => {
	function popout(): Document {
		return document.implementation.createHTMLDocument('popout');
	}
	it('applies to the main body and each tracked popout, never to an untracked body', async () => {
		const { plugin } = await setup({}, { 'demo@@demo-wide': true, 'demo@@demo-accent': '#ff0000' });
		const pop = popout();
		const stranger = popout();
		plugin.trackDoc(pop);
		plugin.apply();
		for (const d of [document, pop]) {
			expect(d.body.classList.contains('demo-wide')).toBe(true);
			expect(d.body.style.getPropertyValue('--demo-accent')).toBe('#ff0000');
		}
		expect(stranger.body.classList.length).toBe(0);
		expect(stranger.body.getAttribute('style')).toBeNull();
	});
	it('closing a popout cleans it, and unload cleans every window', async () => {
		const { plugin } = await setup({}, { 'demo@@demo-wide': true, 'demo@@demo-accent': '#ff0000' });
		const a = popout();
		const b = popout();
		plugin.trackDoc(a);
		plugin.trackDoc(b);
		plugin.apply();
		plugin.forgetDoc(a);
		expect(a.body.classList.contains('demo-wide')).toBe(false);
		expect(a.body.style.getPropertyValue('--demo-accent')).toBe('');
		plugin.apply();
		expect(a.body.classList.contains('demo-wide')).toBe(false);
		plugin.onunload();
		for (const d of [document, b]) {
			expect(d.body.classList.contains('demo-wide')).toBe(false);
			expect(d.body.style.getPropertyValue('--demo-accent')).toBe('');
		}
		expect(plugin.sections).toEqual([]);
		expect(plugin.errors).toEqual([]);
		expect(plugin.undo).toEqual([]);
		expect(plugin.pro).toBeNull();
		expect(plugin.settingTab).toBeNull();
		expect(() => plugin.onunload()).not.toThrow();
	});
	it('a focused popout does not take the values of the main window', async () => {
		const { plugin } = await setup({}, { 'demo@@demo-accent': '#ff0000' });
		const pop = popout();
		plugin.trackDoc(pop);
		plugin.apply();
		plugin.store = { ...plugin.store, values: {} };
		plugin.apply();
		expect(document.body.style.getPropertyValue('--demo-accent')).toBe('');
		expect(pop.body.style.getPropertyValue('--demo-accent')).toBe('');
	});
});

/** A stand-in for Setting that keeps the handlers of its buttons and its search box. */
function fakeSetting() {
	const h: { buttons: Record<string, () => void>; search?: (v: string) => void; toggle?: (v: boolean) => void } = { buttons: {} };
	const chain = <T extends object>(o: T): T => new Proxy(o, { get: (t, k) => (k in t ? (t as Record<string | symbol, unknown>)[k] : () => chain(o)) });
	const s = {
		settingEl: document.createElement('div'),
		addButton(cb: (b: unknown) => void) {
			let text = '';
			const b = chain({ setButtonText: (t: string) => ((text = t), b), onClick: (f: () => void) => ((h.buttons[text] = f), b) });
			cb(b);
			return s;
		},
		addExtraButton(cb: (b: unknown) => void) {
			let tip = '';
			const b = chain({ setTooltip: (t: string) => ((tip = t), b), onClick: (f: () => void) => ((h.buttons[tip] = f), b) });
			cb(b);
			return s;
		},
		addSearch(cb: (c: unknown) => void) {
			const c = chain({ onChange: (f: (v: string) => void) => ((h.search = f), c) });
			cb(c);
			return s;
		},
		addToggle(cb: (c: unknown) => void) {
			const c = chain({ onChange: (f: (v: boolean) => void) => ((h.toggle = f), c) });
			cb(c);
			return s;
		},
	};
	return { s: chain(s), h };
}

describe('R02 and R03 Pro gates in the settings tab', () => {
	async function tab(values: Record<string, unknown> = {}) {
		const ctx = await setup({}, { ...values, [META_KEY]: { presets: [{ name: 'P', values: { 'demo@@demo-size': 9 } }] } });
		const { CssSettingsPanelSettingTab } = await import('../src/settings');
		const t = new CssSettingsPanelSettingTab(ctx.app as never, ctx.plugin);
		const flat = (items: unknown[]): { name?: string; render?: (s: unknown) => void }[] =>
			items.flatMap((i) => [i as { name?: string; render?: (s: unknown) => void }, ...flat(((i as { items?: unknown[] }).items ?? []) as unknown[])]);
		return { ...ctx, t, rows: flat(t.getSettingDefinitions() as unknown[]) };
	}
	it('preset Apply with no license opens no confirm and keeps the values', async () => {
		const c = captureConfirm();
		const { plugin, rows } = await tab({ 'demo@@demo-size': 3 });
		const row = rows.find((r) => r.name === 'P')!;
		const f = fakeSetting();
		row.render!(f.s);
		f.h.buttons.Apply!();
		await flush();
		expect(c.opened()).toBe(0);
		expect(plugin.store.values).toEqual({ 'demo@@demo-size': 3 });
	});
	it('search with no license keeps the filter off', async () => {
		const { t, rows } = await tab();
		const f = fakeSetting();
		rows.find((r) => r.name === 'Search')!.render!(f.s);
		f.h.search!('accent');
		f.h.toggle!(true);
		expect(t.query).toBe('');
		expect(t.changedOnly).toBe(false);
	});
	it('preset Apply with a license asks first', async () => {
		bindPro({ isPro: () => true, onChange: () => () => undefined } as never);
		const c = captureConfirm();
		const { rows } = await tab();
		const f = fakeSetting();
		rows.find((r) => r.name === 'P')!.render!(f.s);
		f.h.buttons.Apply!();
		expect(c.opened()).toBe(1);
	});
});

describe('R01 rival list', () => {
	it('names all three rivals', () => {
		expect([...RIVALS].sort()).toEqual(['obsidian-style-settings', 'style-manager', 'style-tuner']);
	});
});
