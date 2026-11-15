import { browser, expect } from '@wdio/globals';
import { pluginId, reloadPlugin } from './load';

interface Probe {
	sections: string[];
	errors: string[];
	wide: boolean;
	accentVar: string;
	color: string;
	margin: string;
	padding: string;
}

/** Reads the plugin state, the body class and the computed style of a probe element. */
async function probe(): Promise<Probe> {
	return browser.executeObsidian(({ app }, id) => {
		const plugin = (app as unknown as { plugins: { plugins: Record<string, { sections: { id: string }[]; errors: { name: string }[] }> } }).plugins.plugins[id];
		const el = document.body.createDiv({ cls: 'csp-e2e-probe' });
		const cs = getComputedStyle(el);
		const out = {
			sections: (plugin?.sections ?? []).map((s) => s.id),
			errors: (plugin?.errors ?? []).map((e) => e.name),
			wide: document.body.classList.contains('csp-e2e-wide'),
			accentVar: getComputedStyle(document.body).getPropertyValue('--csp-e2e-accent').trim(),
			color: cs.color,
			margin: cs.marginLeft,
			padding: cs.paddingLeft,
		};
		el.remove();
		return out;
	}, pluginId);
}

async function waitParsed(): Promise<void> {
	await browser.executeObsidian(async ({ app }) => {
		const custom = (app as unknown as { customCss?: { setCssEnabledStatus?: (n: string, on: boolean) => void } }).customCss;
		custom?.setCssEnabledStatus?.('csp-e2e', true);
		await new Promise((r) => setTimeout(r, 400));
	});
	await browser.waitUntil(async () => (await probe()).sections.includes('csp-e2e'), { timeout: 10000 });
}

async function setValue(k: string, v: unknown): Promise<void> {
	await browser.executeObsidian(
		async ({ app }, id, k, v) => {
			const plugin = (app as unknown as { plugins: { plugins: Record<string, { changeValue(k: string, v: unknown, l: string): Promise<void> }> } }).plugins.plugins[id];
			await plugin?.changeValue(k, v, 'e2e');
		},
		pluginId,
		k,
		v,
	);
}

describe(`${pluginId} smoke test`, function () {
	it('is enabled and reloads with no console errors', async function () {
		const state = await reloadPlugin(pluginId);
		expect(state).toEqual({ enabled: true, reloaded: true, errors: [] });
	});

	it('reads every block of the snippet, and the broken block gives one error row', async function () {
		await waitParsed();
		const p = await probe();
		expect(p.sections).toEqual(expect.arrayContaining(['csp-e2e', 'csp-second']));
		expect(p.errors).toContain('Broken Block');
		expect(p.wide).toBe(false);
		expect(p.color).toBe('rgb(0, 0, 255)');
	});

	it('a class toggle sets the body class, and a color sets the computed variable', async function () {
		await setValue('csp-e2e@@csp-e2e-wide', true);
		await setValue('csp-e2e@@csp-e2e-accent', '#ff0000');
		await setValue('csp-second@@csp-e2e-gap', 12);
		const p = await probe();
		expect(p.wide).toBe(true);
		expect(p.accentVar).toBe('#ff0000');
		expect(p.color).toBe('rgb(255, 0, 0)');
		expect(p.margin).toBe('7px');
		expect(p.padding).toBe('12px');
	});

	it('the toggle command flips the class', async function () {
		await browser.executeObsidianCommand(`${pluginId}:toggle-csp-e2e-csp-e2e-wide`);
		await browser.pause(300);
		expect((await probe()).wide).toBe(false);
	});

	it('values survive a reload, and disable removes the class and the variables', async function () {
		await setValue('csp-e2e@@csp-e2e-wide', true);
		const state = await reloadPlugin(pluginId);
		expect(state.errors).toEqual([]);
		await waitParsed();
		await browser.waitUntil(async () => (await probe()).accentVar === '#ff0000', { timeout: 5000 });
		expect((await probe()).wide).toBe(true);
		await browser.executeObsidian(async ({ app }, id) => {
			await (app as unknown as { plugins: { disablePlugin(id: string): Promise<void> } }).plugins.disablePlugin(id);
		}, pluginId);
		const off = await probe();
		expect(off.wide).toBe(false);
		expect(off.accentVar).toBe('');
		expect(off.color).toBe('rgb(0, 0, 255)');
		await browser.executeObsidian(async ({ app }, id) => {
			await (app as unknown as { plugins: { enablePlugin(id: string): Promise<boolean> } }).plugins.enablePlugin(id);
		}, pluginId);
	});
});
