/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as accounts_accounts from "../accounts/accounts.js";
import type * as accounts_avatars from "../accounts/avatars.js";
import type * as accounts_clerk from "../accounts/clerk.js";
import type * as accounts_companies from "../accounts/companies.js";
import type * as accounts_companyDeletion from "../accounts/companyDeletion.js";
import type * as accounts_deletion from "../accounts/deletion.js";
import type * as accounts_deletionActions from "../accounts/deletionActions.js";
import type * as accounts_invitations from "../accounts/invitations.js";
import type * as accounts_lib_accountCleanup from "../accounts/lib/accountCleanup.js";
import type * as accounts_lib_auth from "../accounts/lib/auth.js";
import type * as accounts_lib_authorPresentation from "../accounts/lib/authorPresentation.js";
import type * as accounts_lib_avatar from "../accounts/lib/avatar.js";
import type * as accounts_lib_clerkRequest from "../accounts/lib/clerkRequest.js";
import type * as accounts_lib_companyCleanup from "../accounts/lib/companyCleanup.js";
import type * as accounts_lib_deletionPolicy from "../accounts/lib/deletionPolicy.js";
import type * as accounts_lib_deletionValidators from "../accounts/lib/deletionValidators.js";
import type * as accounts_lib_invitationTokens from "../accounts/lib/invitationTokens.js";
import type * as accounts_lib_invitationValidators from "../accounts/lib/invitationValidators.js";
import type * as accounts_lib_permissions from "../accounts/lib/permissions.js";
import type * as accounts_lib_preferences from "../accounts/lib/preferences.js";
import type * as accounts_lib_setup from "../accounts/lib/setup.js";
import type * as accounts_lib_views from "../accounts/lib/views.js";
import type * as accounts_memberships from "../accounts/memberships.js";
import type * as accounts_profiles from "../accounts/profiles.js";
import type * as buyer_activity from "../buyer/activity.js";
import type * as buyer_lib_activityValidators from "../buyer/lib/activityValidators.js";
import type * as buyer_lib_quotas from "../buyer/lib/quotas.js";
import type * as buyer_lib_validators from "../buyer/lib/validators.js";
import type * as buyer_links from "../buyer/links.js";
import type * as contracts_approvals from "../contracts/approvals.js";
import type * as contracts_contracts from "../contracts/contracts.js";
import type * as contracts_email from "../contracts/email.js";
import type * as contracts_lib_buyer from "../contracts/lib/buyer.js";
import type * as contracts_lib_changeValidators from "../contracts/lib/changeValidators.js";
import type * as contracts_lib_cleanup from "../contracts/lib/cleanup.js";
import type * as contracts_lib_cleanupValidators from "../contracts/lib/cleanupValidators.js";
import type * as contracts_lib_directory from "../contracts/lib/directory.js";
import type * as contracts_lib_policy from "../contracts/lib/policy.js";
import type * as contracts_lib_savedValidators from "../contracts/lib/savedValidators.js";
import type * as contracts_lib_saving from "../contracts/lib/saving.js";
import type * as contracts_lib_startupValidators from "../contracts/lib/startupValidators.js";
import type * as contracts_lib_state from "../contracts/lib/state.js";
import type * as contracts_lib_validators from "../contracts/lib/validators.js";
import type * as crons from "../crons.js";
import type * as csm_bookings from "../csm/bookings.js";
import type * as csm_lib_availability from "../csm/lib/availability.js";
import type * as csm_lib_bookingValidators from "../csm/lib/bookingValidators.js";
import type * as csm_lib_bookings from "../csm/lib/bookings.js";
import type * as csm_lib_cal from "../csm/lib/cal.js";
import type * as discussions_discussions from "../discussions/discussions.js";
import type * as discussions_invalidation from "../discussions/invalidation.js";
import type * as discussions_lib_capacity from "../discussions/lib/capacity.js";
import type * as discussions_lib_cleanup from "../discussions/lib/cleanup.js";
import type * as discussions_lib_cleanupValidators from "../discussions/lib/cleanupValidators.js";
import type * as discussions_lib_commands from "../discussions/lib/commands.js";
import type * as discussions_lib_context from "../discussions/lib/context.js";
import type * as discussions_lib_service from "../discussions/lib/service.js";
import type * as discussions_lib_validators from "../discussions/lib/validators.js";
import type * as email_deliveries from "../email/deliveries.js";
import type * as email_lib_loops from "../email/lib/loops.js";
import type * as email_lib_notifications from "../email/lib/notifications.js";
import type * as email_lib_pool from "../email/lib/pool.js";
import type * as email_lib_quota from "../email/lib/quota.js";
import type * as email_lib_validators from "../email/lib/validators.js";
import type * as exports_contracts from "../exports/contracts.js";
import type * as exports_lib_validators from "../exports/lib/validators.js";
import type * as exports_word from "../exports/word.js";
import type * as http from "../http.js";
import type * as hubspot_cleanup from "../hubspot/cleanup.js";
import type * as hubspot_connections from "../hubspot/connections.js";
import type * as hubspot_deals from "../hubspot/deals.js";
import type * as hubspot_delivery from "../hubspot/delivery.js";
import type * as hubspot_lib_api from "../hubspot/lib/api.js";
import type * as hubspot_lib_attachments from "../hubspot/lib/attachments.js";
import type * as hubspot_lib_config from "../hubspot/lib/config.js";
import type * as hubspot_lib_credentials from "../hubspot/lib/credentials.js";
import type * as hubspot_lib_dealHealth from "../hubspot/lib/dealHealth.js";
import type * as hubspot_lib_deliveryPolicy from "../hubspot/lib/deliveryPolicy.js";
import type * as hubspot_lib_deliveryQueue from "../hubspot/lib/deliveryQueue.js";
import type * as hubspot_lib_destinations from "../hubspot/lib/destinations.js";
import type * as hubspot_lib_installation from "../hubspot/lib/installation.js";
import type * as hubspot_lib_oAuth from "../hubspot/lib/oAuth.js";
import type * as hubspot_lib_pools from "../hubspot/lib/pools.js";
import type * as hubspot_lib_quoteDiagnostics from "../hubspot/lib/quoteDiagnostics.js";
import type * as hubspot_lib_quoteIdentity from "../hubspot/lib/quoteIdentity.js";
import type * as hubspot_lib_quoteProvider from "../hubspot/lib/quoteProvider.js";
import type * as hubspot_lib_quoteSettings from "../hubspot/lib/quoteSettings.js";
import type * as hubspot_lib_quoteValidators from "../hubspot/lib/quoteValidators.js";
import type * as hubspot_lib_records from "../hubspot/lib/records.js";
import type * as hubspot_lib_removals from "../hubspot/lib/removals.js";
import type * as hubspot_lib_validators from "../hubspot/lib/validators.js";
import type * as hubspot_oAuth from "../hubspot/oAuth.js";
import type * as hubspot_operations from "../hubspot/operations.js";
import type * as hubspot_quoteActions from "../hubspot/quoteActions.js";
import type * as hubspot_quoteRecovery from "../hubspot/quoteRecovery.js";
import type * as hubspot_quotes from "../hubspot/quotes.js";
import type * as hubspot_quotesInstallation from "../hubspot/quotesInstallation.js";
import type * as hubspot_recipients from "../hubspot/recipients.js";
import type * as hubspot_sender from "../hubspot/sender.js";
import type * as hubspot_uninstall from "../hubspot/uninstall.js";
import type * as platform_cleanup from "../platform/cleanup.js";
import type * as platform_lib_apiErrors from "../platform/lib/apiErrors.js";
import type * as platform_lib_cleanup from "../platform/lib/cleanup.js";
import type * as platform_lib_cleanupJobs from "../platform/lib/cleanupJobs.js";
import type * as platform_lib_cleanupValidators from "../platform/lib/cleanupValidators.js";
import type * as platform_lib_contentOmission from "../platform/lib/contentOmission.js";
import type * as platform_lib_httpCors from "../platform/lib/httpCors.js";
import type * as platform_lib_httpSecurity from "../platform/lib/httpSecurity.js";
import type * as platform_lib_names from "../platform/lib/names.js";
import type * as platform_lib_operationReceiptValidators from "../platform/lib/operationReceiptValidators.js";
import type * as platform_lib_provision from "../platform/lib/provision.js";
import type * as platform_lib_rateLimits from "../platform/lib/rateLimits.js";
import type * as platform_lib_scheduledJobs from "../platform/lib/scheduledJobs.js";
import type * as platform_lib_storage from "../platform/lib/storage.js";
import type * as platform_lib_storageCapacity from "../platform/lib/storageCapacity.js";
import type * as platform_lib_uploadHttp from "../platform/lib/uploadHttp.js";
import type * as platform_maintenance from "../platform/maintenance.js";
import type * as platform_operationReceipts from "../platform/operationReceipts.js";
import type * as platform_operator from "../platform/operator.js";
import type * as platform_recovery from "../platform/recovery.js";
import type * as platform_startup from "../platform/startup.js";
import type * as platform_storageOwnership from "../platform/storageOwnership.js";
import type * as playbook_items from "../playbook/items.js";
import type * as playbook_lib_itemRevisions from "../playbook/lib/itemRevisions.js";
import type * as playbook_lib_validators from "../playbook/lib/validators.js";
import type * as templates_authoringValidation from "../templates/authoringValidation.js";
import type * as templates_lib_authoringSource from "../templates/lib/authoringSource.js";
import type * as templates_lib_capacity from "../templates/lib/capacity.js";
import type * as templates_lib_pointer from "../templates/lib/pointer.js";
import type * as templates_lib_release from "../templates/lib/release.js";
import type * as templates_lib_revisionCapacity from "../templates/lib/revisionCapacity.js";
import type * as templates_lib_setupValidators from "../templates/lib/setupValidators.js";
import type * as templates_lib_sourceStorage from "../templates/lib/sourceStorage.js";
import type * as templates_lib_sourceValidators from "../templates/lib/sourceValidators.js";
import type * as templates_lib_validation from "../templates/lib/validation.js";
import type * as templates_lib_validators from "../templates/lib/validators.js";
import type * as templates_lib_versionPolicy from "../templates/lib/versionPolicy.js";
import type * as templates_lib_versionReads from "../templates/lib/versionReads.js";
import type * as templates_lib_versionWrites from "../templates/lib/versionWrites.js";
import type * as templates_setup from "../templates/setup.js";
import type * as templates_sourceParser from "../templates/sourceParser.js";
import type * as templates_sources from "../templates/sources.js";
import type * as templates_templates from "../templates/templates.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  "accounts/accounts": typeof accounts_accounts;
  "accounts/avatars": typeof accounts_avatars;
  "accounts/clerk": typeof accounts_clerk;
  "accounts/companies": typeof accounts_companies;
  "accounts/companyDeletion": typeof accounts_companyDeletion;
  "accounts/deletion": typeof accounts_deletion;
  "accounts/deletionActions": typeof accounts_deletionActions;
  "accounts/invitations": typeof accounts_invitations;
  "accounts/lib/accountCleanup": typeof accounts_lib_accountCleanup;
  "accounts/lib/auth": typeof accounts_lib_auth;
  "accounts/lib/authorPresentation": typeof accounts_lib_authorPresentation;
  "accounts/lib/avatar": typeof accounts_lib_avatar;
  "accounts/lib/clerkRequest": typeof accounts_lib_clerkRequest;
  "accounts/lib/companyCleanup": typeof accounts_lib_companyCleanup;
  "accounts/lib/deletionPolicy": typeof accounts_lib_deletionPolicy;
  "accounts/lib/deletionValidators": typeof accounts_lib_deletionValidators;
  "accounts/lib/invitationTokens": typeof accounts_lib_invitationTokens;
  "accounts/lib/invitationValidators": typeof accounts_lib_invitationValidators;
  "accounts/lib/permissions": typeof accounts_lib_permissions;
  "accounts/lib/preferences": typeof accounts_lib_preferences;
  "accounts/lib/setup": typeof accounts_lib_setup;
  "accounts/lib/views": typeof accounts_lib_views;
  "accounts/memberships": typeof accounts_memberships;
  "accounts/profiles": typeof accounts_profiles;
  "buyer/activity": typeof buyer_activity;
  "buyer/lib/activityValidators": typeof buyer_lib_activityValidators;
  "buyer/lib/quotas": typeof buyer_lib_quotas;
  "buyer/lib/validators": typeof buyer_lib_validators;
  "buyer/links": typeof buyer_links;
  "contracts/approvals": typeof contracts_approvals;
  "contracts/contracts": typeof contracts_contracts;
  "contracts/email": typeof contracts_email;
  "contracts/lib/buyer": typeof contracts_lib_buyer;
  "contracts/lib/changeValidators": typeof contracts_lib_changeValidators;
  "contracts/lib/cleanup": typeof contracts_lib_cleanup;
  "contracts/lib/cleanupValidators": typeof contracts_lib_cleanupValidators;
  "contracts/lib/directory": typeof contracts_lib_directory;
  "contracts/lib/policy": typeof contracts_lib_policy;
  "contracts/lib/savedValidators": typeof contracts_lib_savedValidators;
  "contracts/lib/saving": typeof contracts_lib_saving;
  "contracts/lib/startupValidators": typeof contracts_lib_startupValidators;
  "contracts/lib/state": typeof contracts_lib_state;
  "contracts/lib/validators": typeof contracts_lib_validators;
  crons: typeof crons;
  "csm/bookings": typeof csm_bookings;
  "csm/lib/availability": typeof csm_lib_availability;
  "csm/lib/bookingValidators": typeof csm_lib_bookingValidators;
  "csm/lib/bookings": typeof csm_lib_bookings;
  "csm/lib/cal": typeof csm_lib_cal;
  "discussions/discussions": typeof discussions_discussions;
  "discussions/invalidation": typeof discussions_invalidation;
  "discussions/lib/capacity": typeof discussions_lib_capacity;
  "discussions/lib/cleanup": typeof discussions_lib_cleanup;
  "discussions/lib/cleanupValidators": typeof discussions_lib_cleanupValidators;
  "discussions/lib/commands": typeof discussions_lib_commands;
  "discussions/lib/context": typeof discussions_lib_context;
  "discussions/lib/service": typeof discussions_lib_service;
  "discussions/lib/validators": typeof discussions_lib_validators;
  "email/deliveries": typeof email_deliveries;
  "email/lib/loops": typeof email_lib_loops;
  "email/lib/notifications": typeof email_lib_notifications;
  "email/lib/pool": typeof email_lib_pool;
  "email/lib/quota": typeof email_lib_quota;
  "email/lib/validators": typeof email_lib_validators;
  "exports/contracts": typeof exports_contracts;
  "exports/lib/validators": typeof exports_lib_validators;
  "exports/word": typeof exports_word;
  http: typeof http;
  "hubspot/cleanup": typeof hubspot_cleanup;
  "hubspot/connections": typeof hubspot_connections;
  "hubspot/deals": typeof hubspot_deals;
  "hubspot/delivery": typeof hubspot_delivery;
  "hubspot/lib/api": typeof hubspot_lib_api;
  "hubspot/lib/attachments": typeof hubspot_lib_attachments;
  "hubspot/lib/config": typeof hubspot_lib_config;
  "hubspot/lib/credentials": typeof hubspot_lib_credentials;
  "hubspot/lib/dealHealth": typeof hubspot_lib_dealHealth;
  "hubspot/lib/deliveryPolicy": typeof hubspot_lib_deliveryPolicy;
  "hubspot/lib/deliveryQueue": typeof hubspot_lib_deliveryQueue;
  "hubspot/lib/destinations": typeof hubspot_lib_destinations;
  "hubspot/lib/installation": typeof hubspot_lib_installation;
  "hubspot/lib/oAuth": typeof hubspot_lib_oAuth;
  "hubspot/lib/pools": typeof hubspot_lib_pools;
  "hubspot/lib/quoteDiagnostics": typeof hubspot_lib_quoteDiagnostics;
  "hubspot/lib/quoteIdentity": typeof hubspot_lib_quoteIdentity;
  "hubspot/lib/quoteProvider": typeof hubspot_lib_quoteProvider;
  "hubspot/lib/quoteSettings": typeof hubspot_lib_quoteSettings;
  "hubspot/lib/quoteValidators": typeof hubspot_lib_quoteValidators;
  "hubspot/lib/records": typeof hubspot_lib_records;
  "hubspot/lib/removals": typeof hubspot_lib_removals;
  "hubspot/lib/validators": typeof hubspot_lib_validators;
  "hubspot/oAuth": typeof hubspot_oAuth;
  "hubspot/operations": typeof hubspot_operations;
  "hubspot/quoteActions": typeof hubspot_quoteActions;
  "hubspot/quoteRecovery": typeof hubspot_quoteRecovery;
  "hubspot/quotes": typeof hubspot_quotes;
  "hubspot/quotesInstallation": typeof hubspot_quotesInstallation;
  "hubspot/recipients": typeof hubspot_recipients;
  "hubspot/sender": typeof hubspot_sender;
  "hubspot/uninstall": typeof hubspot_uninstall;
  "platform/cleanup": typeof platform_cleanup;
  "platform/lib/apiErrors": typeof platform_lib_apiErrors;
  "platform/lib/cleanup": typeof platform_lib_cleanup;
  "platform/lib/cleanupJobs": typeof platform_lib_cleanupJobs;
  "platform/lib/cleanupValidators": typeof platform_lib_cleanupValidators;
  "platform/lib/contentOmission": typeof platform_lib_contentOmission;
  "platform/lib/httpCors": typeof platform_lib_httpCors;
  "platform/lib/httpSecurity": typeof platform_lib_httpSecurity;
  "platform/lib/names": typeof platform_lib_names;
  "platform/lib/operationReceiptValidators": typeof platform_lib_operationReceiptValidators;
  "platform/lib/provision": typeof platform_lib_provision;
  "platform/lib/rateLimits": typeof platform_lib_rateLimits;
  "platform/lib/scheduledJobs": typeof platform_lib_scheduledJobs;
  "platform/lib/storage": typeof platform_lib_storage;
  "platform/lib/storageCapacity": typeof platform_lib_storageCapacity;
  "platform/lib/uploadHttp": typeof platform_lib_uploadHttp;
  "platform/maintenance": typeof platform_maintenance;
  "platform/operationReceipts": typeof platform_operationReceipts;
  "platform/operator": typeof platform_operator;
  "platform/recovery": typeof platform_recovery;
  "platform/startup": typeof platform_startup;
  "platform/storageOwnership": typeof platform_storageOwnership;
  "playbook/items": typeof playbook_items;
  "playbook/lib/itemRevisions": typeof playbook_lib_itemRevisions;
  "playbook/lib/validators": typeof playbook_lib_validators;
  "templates/authoringValidation": typeof templates_authoringValidation;
  "templates/lib/authoringSource": typeof templates_lib_authoringSource;
  "templates/lib/capacity": typeof templates_lib_capacity;
  "templates/lib/pointer": typeof templates_lib_pointer;
  "templates/lib/release": typeof templates_lib_release;
  "templates/lib/revisionCapacity": typeof templates_lib_revisionCapacity;
  "templates/lib/setupValidators": typeof templates_lib_setupValidators;
  "templates/lib/sourceStorage": typeof templates_lib_sourceStorage;
  "templates/lib/sourceValidators": typeof templates_lib_sourceValidators;
  "templates/lib/validation": typeof templates_lib_validation;
  "templates/lib/validators": typeof templates_lib_validators;
  "templates/lib/versionPolicy": typeof templates_lib_versionPolicy;
  "templates/lib/versionReads": typeof templates_lib_versionReads;
  "templates/lib/versionWrites": typeof templates_lib_versionWrites;
  "templates/setup": typeof templates_setup;
  "templates/sourceParser": typeof templates_sourceParser;
  "templates/sources": typeof templates_sources;
  "templates/templates": typeof templates_templates;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  rateLimiter: import("@convex-dev/rate-limiter/_generated/component.js").ComponentApi<"rateLimiter">;
  hubspotInteractivePool: import("@convex-dev/workpool/_generated/component.js").ComponentApi<"hubspotInteractivePool">;
  hubspotBackgroundPool: import("@convex-dev/workpool/_generated/component.js").ComponentApi<"hubspotBackgroundPool">;
  emailPool: import("@convex-dev/workpool/_generated/component.js").ComponentApi<"emailPool">;
};
