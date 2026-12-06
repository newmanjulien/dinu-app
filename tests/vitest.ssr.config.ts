import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { svelte } from '@sveltejs/vite-plugin-svelte';
const local = (path: string) => fileURLToPath(new URL(path, import.meta.url));
export default defineConfig({
	plugins: [svelte({ configFile: false })],
	resolve: {
		conditions: ['node'],
		alias: {
			$lib: local('../src/lib'),
			$convex: local('../src/convex'),
			'$app/environment': local('./ssr/harnesses/environment.ts'),
			'$env/dynamic/public': local('./ssr/harnesses/environment.ts'),
			'$app/state': local('./support/navigation.svelte.ts'),
			'$app/paths': local('./support/navigation.svelte.ts'),
			'$app/navigation': local('./support/navigation.svelte.ts')
		}
	},
	test: { include: ['tests/ssr/*.test.ts'], environment: 'node', restoreMocks: true }
});
