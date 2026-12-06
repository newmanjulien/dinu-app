import type { FunctionReturnType } from 'convex/server';
import { getContext, setContext } from 'svelte';
import type { api } from '../../../convex/_generated/api';
import type { SavedStartup, SavedStartupContent } from './saved';
import type { TemplateStartup, TemplateStartupContent } from './template';

export type StartupIdentity = {
	sessionId: string;
	userId: string;
};
export type StartupData = FunctionReturnType<typeof api.accounts.accounts.homeBootstrap> &
	StartupIdentity;
const key = Symbol('startup-data');
export const setStartupData = (read: () => StartupData | null) => setContext(key, read);
export const useStartupData = () => getContext<() => StartupData | null>(key) ?? (() => null);

// The same initial authority supplies account assistance across Home and document routes.
export type StartupAccount = Pick<StartupData, 'viewer' | 'sessionId' | 'userId'>;
const accountKey = Symbol('startup-account');
export const setStartupAccount = (read: () => StartupAccount | null) =>
	setContext(accountKey, read);
export const useStartupAccount = () =>
	getContext<() => StartupAccount | null>(accountKey) ?? (() => null);

const savedKey = Symbol('saved-startup');
export const setSavedStartup = (startup: {
	read: () => SavedStartup | null;
	content: Promise<SavedStartupContent | null>;
}) => setContext(savedKey, startup);
export const useSavedStartup = () =>
	getContext<
		| {
				read: () => SavedStartup | null;
				content: Promise<SavedStartupContent | null>;
		  }
		| undefined
	>(savedKey);

// Atomic, read-only assistance for the initial Home frame; never account admission.
const previewKey = Symbol('startup-preview');
export const setStartupPreview = (read: () => StartupData | null) => setContext(previewKey, read);
export const useStartupPreview = () =>
	getContext<() => StartupData | null>(previewKey) ?? (() => null);

export type StartupHome = NonNullable<
	FunctionReturnType<typeof api.accounts.accounts.homeBootstrap>['home']
> &
	StartupIdentity;
const homeKey = Symbol('startup-home');
export const setStartupHome = (read: () => StartupHome | null) => setContext(homeKey, read);

export type StartupSetup = NonNullable<
	FunctionReturnType<typeof api.accounts.accounts.homeBootstrap>['setup']
> &
	StartupIdentity;

const templateKey = Symbol('template-startup');
export const setTemplateStartup = (startup: {
	read: () => TemplateStartup | null;
	opportunity: () => TemplateStartup | null;
	content: Promise<TemplateStartupContent | null>;
}) => setContext(templateKey, startup);
export const useTemplateStartup = () =>
	getContext<
		| {
				read: () => TemplateStartup | null;
				opportunity: () => TemplateStartup | null;
				content: Promise<TemplateStartupContent | null>;
		  }
		| undefined
	>(templateKey);
