import fs from 'node:fs';
import { posix } from 'node:path';
/** @typedef {{file:string;imports:string[];modules:string[]}} Chunk */
/** @param {string} id */
function modulePath(id) {
	// The producer uses project-relative IDs. Preserve query/virtual identity:
	// a style-only or wrapped module cannot cover an executable loading root.
	return posix.normalize(id.replaceAll('\\', '/'));
}
/** @type {Chunk[]} */
const chunks = JSON.parse(fs.readFileSync('.svelte-kit/loading-modules.json', 'utf8'));
const byFile = new Map(chunks.map((chunk) => [chunk.file, chunk]));
/** @type {Map<string, Set<Chunk>>} */
const byModule = new Map();
for (const chunk of chunks) {
	for (const id of chunk.modules) {
		const module = modulePath(id);
		let entries = byModule.get(module);
		if (!entries) {
			entries = new Set();
			byModule.set(module, entries);
		}
		entries.add(chunk);
	}
}
/** @param {Chunk[]} roots */
function closure(roots) {
	const visited = new Set();
	/** @param {string} file */
	function visit(file) {
		if (visited.has(file)) return;
		visited.add(file);
		const chunk = byFile.get(file);
		if (!chunk) throw new Error(`Missing emitted chunk ${file}`);
		chunk.imports.forEach(visit);
	}
	roots.forEach((chunk) => visit(chunk.file));
	return [...visited].flatMap((file) => byFile.get(file)?.modules ?? []).map(modulePath);
}
const tenantRuntimeBannedOnFrame0 = [
	'/src/lib/workspace/state/tenant-workspace.svelte.ts',
	'/src/lib/workspace/components/TenantWorkspaceHost.svelte',
	'/src/lib/contracts/state/contract-store.svelte.ts',
	'/src/lib/playbook/state/playbook-store.svelte.ts',
	'/src/lib/playbook/state/template-source.svelte.ts',
	'/src/lib/data/immutable-storage.ts',
	'/src/lib/contracts/snapshot-storage.ts',
	'/src/lib/data/template-storage.ts'
];
const heavy = [
	'/src/lib/document/runtime/workspace-factory.ts',
	'/src/lib/document/pagination/profiler.ts',
	'/src/lib/document/components/viewer/DocumentViewer.svelte',
	'/src/lib/playbook/state/authoring-controller.svelte.ts',
	'/src/lib/document/export/word.ts',
	'/node_modules/fflate/',
	'/src/lib/document/search/search-session.svelte.ts',
	'/src/lib/document/components/tools/DocumentSearchTools.svelte',
	'/src/lib/document/components/layout/UtilityPanel.svelte',
	'/src/lib/document/components/tools/DocumentSearchPanel.svelte'
];
// These bodies were previously checked inside the public account-frame closure.
const workspaceLoadingRoots = [
	'settings',
	'team',
	'contracts/[id]/settings',
	'integrations',
	'integrations/[slug]',
	'guides',
	'guides/[slug]',
	'template/setup',
	'template',
	'contracts/(document)/[id]',
	'contracts/(document)/new'
].flatMap((route) => [
	`/src/routes/(app)/(workspace)/${route}/+page.ts`,
	`/src/routes/(app)/(workspace)/${route}/Loading.svelte`
]);
const loadingGroups = /** @type {const} */ ([
	[
		'public account frame',
		[
			'/src/routes/+layout.svelte',
			'/src/routes/(app)/+layout.svelte',
			'/src/routes/(app)/(workspace)/+layout.svelte'
		]
	],
	['workspace route loading frames', workspaceLoadingRoots],
	['Contracts', ['/src/lib/contracts/components/Contracts.svelte']],
	[
		'persistent Contracts frame',
		[
			'/src/lib/contracts/components/ContractsFrame.svelte',
			'/src/lib/contracts/components/ContractsLive.svelte',
			'/src/lib/contracts/components/ContractsResultsLayout.svelte',
			'/src/lib/contracts/components/ContractCard.svelte',
			'/src/routes/(app)/(workspace)/contracts/+page.svelte'
		]
	],
	[
		'creation admission',
		[
			'/src/lib/contracts/components/NewContract.svelte',
			'/src/lib/contracts/components/ContractCreation.svelte'
		]
	],
	[
		'saved/help admission',
		['/src/lib/contracts/components/ContractRoute.svelte', '/src/lib/help/HelpModal.svelte']
	],
	[
		'buyer contract entry',
		[
			'/src/routes/+layout.svelte',
			'/src/routes/(buyer)/+layout.svelte',
			'/src/routes/(buyer)/[token=buyerCode]/+page.svelte'
		]
	]
]);
for (const [name, roots] of loadingGroups) {
	/** @type {Set<Chunk>} */
	const entries = new Set();
	for (const root of roots) {
		const coverage = byModule.get(modulePath(root));
		if (!coverage?.size) throw new Error(`No emitted chunk covers loading root ${root} (${name})`);
		// Co-emitted roots are independently required but share closure traversal.
		coverage.forEach((chunk) => entries.add(chunk));
	}
	const modules = closure([...entries]);
	const violations = modules.filter((module) => heavy.some((path) => module.includes(path)));
	if (name === 'public account frame')
		violations.push(
			...modules.filter(
				(module) =>
					module.includes('/src/lib/buyer/components/AnonymousProvider.svelte') ||
					tenantRuntimeBannedOnFrame0.some((banned) => module.includes(banned))
			)
		);
	if (name === 'persistent Contracts frame')
		violations.push(
			...modules.filter((module) =>
				tenantRuntimeBannedOnFrame0.some((banned) => module.includes(banned))
			)
		);
	if (name === 'buyer contract entry')
		violations.push(
			...modules.filter((module) =>
				[
					'/node_modules/@clerk/',
					'/node_modules/svelte-clerk/',
					'/src/lib/auth/components/ClerkSessionProvider.svelte',
					'/src/lib/auth/components/AppSessionProvider.svelte'
				].some((banned) => module.includes(banned))
			)
		);
	if (violations.length)
		throw new Error(
			`${name} statically imports heavy dependencies:\n${[...new Set(violations)].join('\n')}`
		);
}
for (const module of [
	...heavy.filter((module) => !module.includes('node_modules')),
	'/src/lib/workspace/state/tenant-workspace.svelte.ts',
	'/src/lib/workspace/components/TenantWorkspaceHost.svelte'
]) {
	if (!byModule.has(modulePath(module)))
		throw new Error(`Missing demanded document module ${module}`);
}
console.log(
	`Loading dependency boundaries passed: ${loadingGroups.reduce((total, [, roots]) => total + roots.length, 0)} roots across ${loadingGroups.length} groups; heavy-import bans, public anonymous-provider exclusion, buyer auth exclusion, Frame-0 tenant-runtime exclusion and demanded modules checked.`
);
