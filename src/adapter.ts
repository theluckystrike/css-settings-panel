// The only file that uses an internal API of Obsidian (app.plugins.enabledPlugins). That API is not public and can change.
// When it is missing, the conflict guard is off and the plugin logs that one time.
import type { App } from 'obsidian';
import type { Sheet } from './parse';

/** Plugins that also apply @settings values. When one of them is on, this plugin applies nothing. */
export const RIVALS = ['obsidian-style-settings', 'style-manager', 'style-tuner'] as const;

let warned = false;

/** Ids of enabled rivals, or null when the plugin list cannot be read. */
export function enabledRivals(app: App): string[] | null {
	const plugins = (app as unknown as { plugins?: { enabledPlugins?: unknown } }).plugins;
	const set = plugins?.enabledPlugins;
	if (!(set instanceof Set)) {
		if (!warned) {
			warned = true;
			console.debug('CSS Settings Panel cannot read the plugin list. The conflict check is off.');
		}
		return null;
	}
	return RIVALS.filter((id) => set.has(id));
}

interface SheetLike {
	href?: string | null;
	ownerNode?: { textContent?: string | null; id?: string; getAttribute?: (n: string) => string | null } | null;
}

/** The text of each loaded sheet. A sheet that throws (for example a cross-origin sheet) is skipped. */
export function collectSheets(list: ArrayLike<SheetLike> | null | undefined): Sheet[] {
	const out: Sheet[] = [];
	if (!list) return out;
	for (let i = 0; i < list.length; i++) {
		try {
			const sheet = list[i];
			const text = sheet?.ownerNode?.textContent ?? '';
			if (!text.includes('@settings')) continue;
			const node = sheet?.ownerNode;
			const source = sheet?.href || node?.id || node?.getAttribute?.('data-name') || `Style sheet ${i + 1}`;
			out.push({ source, text });
		} catch {
			// A sheet that the app cannot read gives nothing. The other sheets still load.
		}
	}
	return out;
}
