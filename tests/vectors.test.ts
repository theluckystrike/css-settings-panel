import { describe, expect, it } from 'vitest';
import vectors from './vectors/css-settings-panel.json';
import { colorVars, textValue } from '../src/values';
import { mergeImport, resetSection } from '../src/store';

const fns: Record<string, (...args: never[]) => unknown> = { colorVars, textValue, resetSection, mergeImport };

describe('golden vectors (packages/spec/vectors/css-settings-panel.json)', () => {
	it('has cases', () => {
		expect(vectors.cases.length).toBeGreaterThanOrEqual(8);
	});
	for (const c of vectors.cases) {
		it(c.name, () => {
			const fn = fns[c.fn];
			expect(fn).toBeTypeOf('function');
			expect(fn!(...(c.args as never[]))).toEqual(c.expected);
		});
	}
});
