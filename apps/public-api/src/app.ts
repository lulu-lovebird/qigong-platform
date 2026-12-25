import Fastify, {
  LogController,
  type FastifyBaseLogger,
  type FastifyLoggerOptions,
  type FastifyReply
} from 'fastify';
import { STATUS_CODES } from 'node:http';
import { types } from 'node:util';
import { createPrivacyLogger, isLogRequestId, ownLogValue } from './log-privacy.js';
import { isLocale, resolveLocale, learnerLocaleCookie } from './ui-localization.js';
import { localizeSystemLabels } from './system-label-localization.js';
import { adminLocaleCookie } from './admin-locale.js';
import { checkApiRuntimePreflight, getMigrationStatus, type Pool } from '@qigong/database';
import {
  registerAdminRoutes,
  type AdminAuthProvider,
  nfcMigrationVersion,
  nfcQuarantineMigrationVersion,
  isNfcEnabled,
  checkNfcFeatureReadiness,
  registerNfcFeature
} from './admin-auth.js';
import { registerExternalJournalRoutes } from './journal-routes.js';
import { registerGuidanceImageRoutes } from './guidance-images.js';
import { registerPublicPrivacyPage } from './public-privacy-page.js';
import { registerLearnerPrivacyRoutes, isLearnerPrivacyError } from './learner-privacy-routes.js';
import {
  registerTelegramOnboarding,
  type TelegramOnboardingConfig
} from './telegram-onboarding.js';
import { registerLineOnboarding, type LineConfig } from './line-onboarding.js';
import { registerVenueEntry, type VenueGuidanceLookup } from './venue-entry.js';
import {
  createVenueEntryAvailability,
  venueEntryCodeSchema,
  registerVenueEntryGuidanceRoutes,
  type VenueEntryModeResolver
} from './venue-entry-guidance.js';
import { lookupManagedVenue } from './venue-management.js';
import { registerWhatsAppOnboarding, type WhatsAppConfig } from './whatsapp-onboarding.js';
import {
  whatsappVenueConfigSchema,
  type WhatsAppVenueConfig
} from './whatsapp-venue-navigation.js';
import {
  checkWhatsAppVenueReadiness,
  registerWhatsAppVenueRoutes
} from './whatsapp-venue-routes.js';
import { registerWhatsAppVenuePages } from './whatsapp-venue-pages.js';
import { registerLearnerHelpPages } from './learner-help-page.js';
import { registerFieldCheckinRoutes } from './field-checkin-routes.js';
import {
  registerVenueQrCheckinRoutes,
  validateVenueQrConfig,
  venueQrMigrationVersion,
  type VenueQrConfig
} from './venue-qr.js';
import type { InviteTransports } from './channel-invites.js';
import { venueDebugMigrationVersion } from './venue-debug.js';
import { registerVenueHistoryRoutes } from './venue-history.js';
import {
  checkVenueFeatureReadiness,
  checkVenueWindowReadiness,
  checkVenueEntryGuidanceReadiness,
  venueEntryGuidanceMigrationVersion,
  validateVenueSuiteConfig,
  venueSuiteMigrationVersion,
  type VenueSuiteConfig,
  type VenueSuiteFeature
} from './venue-suite.js';
import { venueReportingMigrationVersion } from './venue-reporting-service.js';
import { adminMcpRoutes, type AdminMcpResourceMetadataOptions } from './admin-mcp-routes.js';
import type { AdminMcpAuthVerifier } from './admin-mcp-dispatch.js';
import type { AdminMcpReadToolName } from './admin-mcp-contract.js';
import { adminMcpImplementedReadTools } from './admin-mcp-read-model.js';
import type { AdminMcpCampaignStatusPolicy } from './admin-mcp-pg-read-adapter.js';
import {
  registerWebsiteReportingRoutes,
  type WebsiteReportingRouteOptions
} from './website-reporting-routes.js';

// LIFF primary redirects can contain both SDK credentials and private application fragments in the query.
export const apiLogRedaction = Object.freeze({
  paths: [
    'req.url',
    'req.body',
    'req.headers.authorization',
    'req.headers.cookie',
    'req.headers.x-line-access-token',
    'req.headers.x-baiyin-member-assertion',
    'req.headers.x-venue-debug-token',
    'req.headers.x-whatsapp-csrf-token',
    'req.headers.x-telegram-init-data',
    'req.headers.x-telegram-bot-api-secret-token',
    'res.headers.set-cookie'
  ],
  censor: '[REDACTED]'
});

export const minimumMigrationVersion = '0042_activity_consecutive_drafts.sql';
// Exact QR schema compatibility does not enable QR or the old NFC routes.
export const venueAttendanceBadgesMigrationVersion = '0062_venue_attendance_badges.sql';
export const practiceGuidanceMigrationVersion = '0063_practice_guidance.sql';
export const adminMcpMigrationVersion = '0064_admin_mcp_read_facade.sql';
export const whatsappVenueAuthorityMigrationVersion = '0065_whatsapp_venue_authority.sql';
export const practiceBadgeReceiptsMigrationVersion = '0066_practice_badge_receipts.sql';
export const lineProfileChangeOnlyMigrationVersion = '0067_line_profile_change_only.sql';
export const learnerRosterImportMigrationVersion = '0068_learner_roster_import.sql';
export const practiceGuidanceRichCardsMigrationVersion = '0069_practice_guidance_rich_cards.sql';
export const learnerRosterFlexibleMatchMigrationVersion = '0070_learner_roster_flexible_match.sql';
export const whatsappAuthorNamesMigrationVersion = '0071_whatsapp_author_names.sql';
export const websiteReportingPhaseAMigrationVersion = '0072_website_reporting_phase_a.sql';
export const practiceMinutesStatsMigrationVersion = '0073_practice_minutes_stats.sql';
export const whatsappCommunityNotesMigrationVersion = '0074_whatsapp_community_notes.sql';
export const adminLearnerDirectoryMigrationVersion = '0075_admin_learner_directory.sql';
export const editablePrivacyPolicyMigrationVersion = '0076_editable_privacy_policy.sql';
export const websiteLearnerRecordsMigrationVersion = '0077_website_learner_records.sql';
export const retireComboJinggongAndAddWujingMigrationVersion =
  '0078_retire_combo_jinggong_and_add_wujing.sql';
export const wujingInJinggongMigrationVersion = '0079_wujing_in_jinggong_stats_and_badges.sql';
export const adminMcpOidcResolverMigrationVersion = '0080_admin_mcp_oidc_principal_resolver.sql';
export const adminMcpPhase1ReadFacadeMigrationVersion = '0081_admin_mcp_phase1_read_facade.sql';
export const adminMcpPhase2OperationsMigrationVersion = '0082_admin_mcp_phase2_operations.sql';
export const adminMcpPhase2InvitesMigrationVersion = '0083_admin_mcp_phase2_invites.sql';
export const adminMcpPhase2TagsVenuesMigrationVersion = '0084_admin_mcp_phase2_tags_venues.sql';
export const adminMcpPhase2AchievementsMigrationVersion = '0085_admin_mcp_phase2_achievements.sql';
export const adminAchievementPhase2IconsMigrationVersion =
  '0086_admin_achievement_phase2_icons.sql';
export const globalLearnerLeaderboardMigrationVersion = '0087_global_learner_leaderboard.sql';
export const achievementVersionCatalogPerfMigrationVersion =
  '0088_achievement_version_catalog_perf.sql';
export const privacyPolicyMySharesCopyMigrationVersion =
  '0089_update_privacy_policy_my_shares_copy.sql';
export const globalSourceNicknamesMigrationVersion = '0090_global_source_nicknames.sql';
export const practiceMethodEnglishNamesMigrationVersion =
  '0091_update_practice_method_english_names.sql';
export const telegramOptionalLocaleMigrationVersion = '0092_telegram_optional_locale.sql';
export const sgMyHkRosterPartialMatchMigrationVersion = '0093_sg_my_hk_roster_partial_match.sql';
export const crossScriptMigrationVersion = '0094_sg_my_hk_cross_script_email_phone_match.sql';
export const guishouDailyMigrationVersion = '0095_guishou_daily_digest.sql';
export const guishouAllMigrationVersion = '0096_guishou_all_learners.sql';
export const reconsiderMigrationVersion = '0097_reconsider_learner_applications.sql';
export const rosterRecheckMigrationVersion = '0098_roster_pending_recheck.sql';
export const adminEditMigrationVersion = '0100_admin_edit_pending_application.sql';
export const websiteExternalCheckinMigrationVersion = '0104_website_external_checkin_write.sql';
export const maximumMigrationVersion = '0105_jinggong_leaves.sql';
const isBadgeOrProfileSchema = (version: string | null) =>
  version === practiceBadgeReceiptsMigrationVersion ||
  version === lineProfileChangeOnlyMigrationVersion ||
  version === learnerRosterImportMigrationVersion ||
  version === practiceGuidanceRichCardsMigrationVersion ||
  version === learnerRosterFlexibleMatchMigrationVersion ||
  version === whatsappAuthorNamesMigrationVersion ||
  version === websiteReportingPhaseAMigrationVersion ||
  version === practiceMinutesStatsMigrationVersion ||
  version === whatsappCommunityNotesMigrationVersion ||
  version === adminLearnerDirectoryMigrationVersion ||
  version === editablePrivacyPolicyMigrationVersion ||
  version === websiteLearnerRecordsMigrationVersion ||
  version === retireComboJinggongAndAddWujingMigrationVersion ||
  version === wujingInJinggongMigrationVersion ||
  version === adminMcpOidcResolverMigrationVersion ||
  version === adminMcpPhase1ReadFacadeMigrationVersion ||
  version === adminMcpPhase2OperationsMigrationVersion ||
  version === adminMcpPhase2InvitesMigrationVersion ||
  version === adminMcpPhase2TagsVenuesMigrationVersion ||
  version === adminMcpPhase2AchievementsMigrationVersion ||
  version === adminAchievementPhase2IconsMigrationVersion ||
  version === globalLearnerLeaderboardMigrationVersion ||
  version === achievementVersionCatalogPerfMigrationVersion ||
  version === privacyPolicyMySharesCopyMigrationVersion ||
  version === globalSourceNicknamesMigrationVersion ||
  version === practiceMethodEnglishNamesMigrationVersion ||
  version === telegramOptionalLocaleMigrationVersion ||
  version === sgMyHkRosterPartialMatchMigrationVersion ||
  version === crossScriptMigrationVersion ||
  version === guishouDailyMigrationVersion ||
  version === guishouAllMigrationVersion ||
  version === reconsiderMigrationVersion ||
  version === rosterRecheckMigrationVersion ||
  version === adminEditMigrationVersion ||
  version === websiteExternalCheckinMigrationVersion ||
  version === maximumMigrationVersion;
const telegramLearnerReviewMigrationVersion = '0059_telegram_learner_review.sql';
const defaultOffMigrationVersions = new Set([
  minimumMigrationVersion,
  '0043_achievement_rule_versions.sql',
  '0044_achievement_publication_candidates.sql',
  '0045_versioned_achievement_runtime.sql',
  '0046_achievement_evaluation_and_readers.sql',
  '0047_channel_invitations.sql',
  nfcMigrationVersion,
  nfcQuarantineMigrationVersion,
  venueQrMigrationVersion,
  venueSuiteMigrationVersion,
  '0055_venue_distance_debug.sql',
  '0056_venue_cks_distance_debug.sql',
  '0057_venue_test_scope.sql',
  venueDebugMigrationVersion,
  telegramLearnerReviewMigrationVersion,
  venueEntryGuidanceMigrationVersion,
  practiceGuidanceMigrationVersion,
  adminMcpMigrationVersion,
  whatsappVenueAuthorityMigrationVersion,
  practiceBadgeReceiptsMigrationVersion,
  lineProfileChangeOnlyMigrationVersion,
  learnerRosterImportMigrationVersion,
  practiceGuidanceRichCardsMigrationVersion,
  learnerRosterFlexibleMatchMigrationVersion,
  whatsappAuthorNamesMigrationVersion,
  websiteReportingPhaseAMigrationVersion,
  practiceMinutesStatsMigrationVersion,
  whatsappCommunityNotesMigrationVersion,
  adminLearnerDirectoryMigrationVersion,
  editablePrivacyPolicyMigrationVersion,
  websiteLearnerRecordsMigrationVersion,
  retireComboJinggongAndAddWujingMigrationVersion,
  wujingInJinggongMigrationVersion,
  adminMcpOidcResolverMigrationVersion,
  adminMcpPhase1ReadFacadeMigrationVersion,
  adminMcpPhase2OperationsMigrationVersion,
  adminMcpPhase2InvitesMigrationVersion,
  adminMcpPhase2TagsVenuesMigrationVersion,
  adminMcpPhase2AchievementsMigrationVersion,
  adminAchievementPhase2IconsMigrationVersion,
  globalLearnerLeaderboardMigrationVersion,
  achievementVersionCatalogPerfMigrationVersion,
  privacyPolicyMySharesCopyMigrationVersion,
  globalSourceNicknamesMigrationVersion,
  practiceMethodEnglishNamesMigrationVersion,
  telegramOptionalLocaleMigrationVersion,
  sgMyHkRosterPartialMatchMigrationVersion,
  crossScriptMigrationVersion,
  guishouDailyMigrationVersion,
  guishouAllMigrationVersion,
  reconsiderMigrationVersion,
  rosterRecheckMigrationVersion,
  adminEditMigrationVersion,
  websiteExternalCheckinMigrationVersion,
  maximumMigrationVersion
]);
// HTTP error classes can inherit status/message data (unlike log diagnostics,
// which deliberately ignore prototypes). Preserve that compatibility without
// evaluating accessors, and bound traversal for hostile/cyclic proxy prototypes.
const unsafeErrorField = Symbol('unsafe error field');
const errorDataValue = (input: unknown, key: string): unknown => {
  let current = input;
  for (let depth = 0; depth < 8 && typeof current === 'object' && current !== null; depth++) {
    try {
      const descriptor = Object.getOwnPropertyDescriptor(current, key);
      if (descriptor)
        return 'value' in descriptor ? (descriptor.value as unknown) : unsafeErrorField;
      current = Object.getPrototypeOf(current) as unknown;
    } catch {
      return unsafeErrorField;
    }
  }
  return current === null || typeof current !== 'object' ? undefined : unsafeErrorField;
};

const httpErrorStatus = (input: unknown): number | undefined =>
  typeof input === 'number' && Number.isInteger(input) && input >= 400 && input <= 599
    ? input
    : undefined;

// @fastify/error constructors inherit Error.prototype without creating native
// Error instances. Recognize only prototypes from Fastify's public constructor
// catalog, rather than accepting a forgeable generic-error brand on plain data.
const fastifyErrorPrototypes = new Set<object>(
  Object.values(Fastify.errorCodes).map((constructor) => constructor.prototype)
);
const isClientErrorInstance = (input: unknown): boolean => {
  if (types.isNativeError(input)) return true;
  let current = input;
  for (let depth = 0; depth < 8 && typeof current === 'object' && current !== null; depth++) {
    try {
      current = Object.getPrototypeOf(current) as unknown;
      if (typeof current === 'object' && current !== null && fastifyErrorPrototypes.has(current))
        return true;
    } catch {
      return false;
    }
  }
  return false;
};

const privacyErrorCode = (error: unknown) => {
  const message = errorDataValue(error, 'message');
  if (typeof message !== 'string') return undefined;
  if (!types.isNativeError(error)) return undefined;
  // Keep the existing consent classifier without letting it evaluate arbitrary
  // error.message accessors (or proxy get traps).
  if (!isLearnerPrivacyError(new Error(message))) return undefined;
  return message === 'reflection consent required'
    ? 'reflection_consent_required'
    : 'privacy_acceptance_required';
};

interface SafeErrorResponse {
  readonly statusCode: number;
  readonly payload: string;
  readonly retryAfter?: string | number;
}

const safeErrorResponse = (error: unknown, currentStatus: number): SafeErrorResponse => {
  const status = errorDataValue(error, 'status');
  const statusCode = errorDataValue(error, 'statusCode');
  const message = errorDataValue(error, 'message');
  const code = errorDataValue(error, 'code');
  const serialization = errorDataValue(error, 'serialization');
  const ambiguous = [status, statusCode, message, code, serialization].includes(unsafeErrorField);
  const consentCode = ambiguous ? undefined : privacyErrorCode(error);
  const explicitStatus = httpErrorStatus(status) ?? httpErrorStatus(statusCode);
  // A previously selected 4xx does not make an untagged internal exception a
  // client error. In particular, failed 4xx response serialization is a 500.
  const internalFailure =
    serialization !== undefined ||
    (types.isNativeError(error) && explicitStatus === undefined && consentCode === undefined);
  // Match the previous delegated handler's eventual scalar-status precedence,
  // but use the single resolved result for the response, message and log level.
  const finalStatus =
    ambiguous || internalFailure
      ? 500
      : consentCode
        ? 403
        : (explicitStatus ?? httpErrorStatus(currentStatus) ?? 500);
  const title = STATUS_CODES[finalStatus] ?? 'Error';
  const generic = finalStatus >= 500;
  const clientError = !generic && explicitStatus !== undefined && isClientErrorInstance(error);
  const clientCode =
    clientError &&
    ((typeof code === 'string' && code.length <= 128) ||
      typeof code === 'boolean' ||
      (typeof code === 'number' && Number.isFinite(code)))
      ? String(code)
      : undefined;
  const body = consentCode
    ? { error: consentCode }
    : {
        statusCode: finalStatus,
        ...(clientCode !== undefined ? { code: clientCode } : {}),
        error: title,
        message: generic
          ? 'Internal Server Error'
          : clientError && typeof message === 'string' && message.length <= 8192
            ? message
            : title
      };
  // Only Retry-After is required locally. Never pass original headers, inherited
  // fields, objects, arrays or coercion hooks to reply.headers()/Node's writer.
  const headers = ownLogValue(error, 'headers');
  const retryAfter = (() => {
    try {
      return Array.isArray(headers) ? undefined : ownLogValue(headers, 'retry-after');
    } catch {
      // Even Array.isArray throws on a revoked proxy. Headers are optional;
      // discard them without replacing the original failure/status/diagnostic.
      return undefined;
    }
  })();
  const validRetryAfter =
    (typeof retryAfter === 'number' && Number.isSafeInteger(retryAfter) && retryAfter >= 0) ||
    (typeof retryAfter === 'string' &&
      retryAfter.length <= 128 &&
      /^(?:[0-9]+|(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), [0-9]{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) [0-9]{4} [0-9]{2}:[0-9]{2}:[0-9]{2} GMT)$/.test(
        retryAfter
      ));
  return {
    statusCode: finalStatus,
    payload: JSON.stringify(body),
    ...(validRetryAfter ? { retryAfter } : {})
  };
};

interface AppDependencies {
  pool: Pool;
  logger?: FastifyBaseLogger | false;
  logStream?: FastifyLoggerOptions['stream'];
  serviceVersion?: string;
  adminAuth?: AdminAuthProvider;
  adminMcp?: {
    enabled: boolean;
    verifier: AdminMcpAuthVerifier;
    allowedOrigins?: string[];
    enabledTools?: readonly AdminMcpReadToolName[];
    campaignStatus?: AdminMcpCampaignStatusPolicy;
    resourceMetadata?: AdminMcpResourceMetadataOptions;
    writeEnabled?: boolean;
    publicOrigin?: string;
    inviteRevealKey?: Buffer;
  };
  telegramOnboarding?: TelegramOnboardingConfig;
  telegramLearnerReviewEnabled?: boolean;
  line?: LineConfig;
  whatsapp?: WhatsAppConfig;
  whatsappVenue?: WhatsAppVenueConfig;
  venueQr?: VenueQrConfig;
  venueSuite?: VenueSuiteConfig;
  inviteTransports?: InviteTransports;
  websiteReporting?: WebsiteReportingRouteOptions;
}

const legacyVenueEntryMigrationVersions = new Set([
  '0051_venue_qr_attendance.sql',
  '0054_venue_people_read.sql',
  '0055_venue_distance_debug.sql',
  '0056_venue_cks_distance_debug.sql',
  '0057_venue_test_scope.sql'
]);

/** Server-only metadata dispatch. Construction performs no I/O; each valid
 * operation rechecks exact schema and capability evidence before learner SQL. */
export const createVenueEntryModeResolver =
  (pool: Pool): VenueEntryModeResolver =>
  async () => {
    try {
      const status = await getMigrationStatus(
        pool,
        minimumMigrationVersion,
        maximumMigrationVersion,
        'qigong_api_runtime'
      );
      if (status.ready !== true) return 'unavailable';
      if (status.currentVersion && legacyVenueEntryMigrationVersions.has(status.currentVersion))
        return 'legacy';
      if (
        status.currentVersion !== venueDebugMigrationVersion &&
        status.currentVersion !== telegramLearnerReviewMigrationVersion &&
        status.currentVersion !== venueEntryGuidanceMigrationVersion &&
        status.currentVersion !== venueReportingMigrationVersion &&
        status.currentVersion !== practiceGuidanceMigrationVersion &&
        status.currentVersion !== adminMcpMigrationVersion &&
        status.currentVersion !== whatsappVenueAuthorityMigrationVersion &&
        !isBadgeOrProfileSchema(status.currentVersion)
      )
        return 'unavailable';
      if ((await checkVenueWindowReadiness(pool)).ready !== true) return 'unavailable';
      if (
        status.currentVersion !== venueEntryGuidanceMigrationVersion &&
        status.currentVersion !== venueReportingMigrationVersion &&
        status.currentVersion !== practiceGuidanceMigrationVersion &&
        status.currentVersion !== adminMcpMigrationVersion &&
        status.currentVersion !== whatsappVenueAuthorityMigrationVersion &&
        !isBadgeOrProfileSchema(status.currentVersion)
      )
        return 'legacy';
      return (await checkVenueEntryGuidanceReadiness(pool)).ready === true
        ? 'guided'
        : 'unavailable';
    } catch {
      return 'unavailable';
    }
  };

export const checkStartupReadiness = async (
  pool: Pool,
  venueQrEnabled = false,
  venueSuite: VenueSuiteConfig = {},
  venueDebugEnabled = false,
  whatsappVenueEnabled = false
) => {
  const enabledFeatures = (Object.keys(venueSuite) as VenueSuiteFeature[]).filter(
    (feature) => venueSuite[feature]?.enabled === true
  );
  const status = await getMigrationStatus(
    pool,
    minimumMigrationVersion,
    maximumMigrationVersion,
    'qigong_api_runtime'
  );
  // Admit only the exact reviewed forward versions above the old compatibility range.
  // A disabled QR deployment can still run preview/daily practice after migration.
  const migration = {
    ...status,
    ready:
      status.ready &&
      (venueDebugEnabled
        ? venueQrEnabled &&
          (status.currentVersion === venueDebugMigrationVersion ||
            status.currentVersion === telegramLearnerReviewMigrationVersion ||
            status.currentVersion === venueEntryGuidanceMigrationVersion ||
            status.currentVersion === practiceGuidanceMigrationVersion ||
            status.currentVersion === adminMcpMigrationVersion ||
            status.currentVersion === whatsappVenueAuthorityMigrationVersion ||
            isBadgeOrProfileSchema(status.currentVersion))
        : enabledFeatures.length > 0
          ? status.currentVersion === venueSuiteMigrationVersion ||
            status.currentVersion === '0055_venue_distance_debug.sql' ||
            status.currentVersion === '0056_venue_cks_distance_debug.sql' ||
            status.currentVersion === '0057_venue_test_scope.sql' ||
            status.currentVersion === venueDebugMigrationVersion ||
            status.currentVersion === telegramLearnerReviewMigrationVersion ||
            status.currentVersion === venueEntryGuidanceMigrationVersion ||
            status.currentVersion === practiceGuidanceMigrationVersion ||
            status.currentVersion === adminMcpMigrationVersion ||
            status.currentVersion === whatsappVenueAuthorityMigrationVersion ||
            isBadgeOrProfileSchema(status.currentVersion)
          : venueQrEnabled
            ? status.currentVersion === venueQrMigrationVersion ||
              status.currentVersion === venueSuiteMigrationVersion ||
              status.currentVersion === '0055_venue_distance_debug.sql' ||
              status.currentVersion === '0056_venue_cks_distance_debug.sql' ||
              status.currentVersion === '0057_venue_test_scope.sql' ||
              status.currentVersion === venueDebugMigrationVersion ||
              status.currentVersion === telegramLearnerReviewMigrationVersion ||
              status.currentVersion === venueEntryGuidanceMigrationVersion ||
              status.currentVersion === practiceGuidanceMigrationVersion ||
              status.currentVersion === adminMcpMigrationVersion ||
              status.currentVersion === whatsappVenueAuthorityMigrationVersion ||
              isBadgeOrProfileSchema(status.currentVersion)
            : status.currentVersion !== null &&
              defaultOffMigrationVersions.has(status.currentVersion))
  };
  if (!migration.ready)
    return { ready: false as const, reason: 'schema_version_mismatch', migration };
  if (
    whatsappVenueEnabled &&
    status.currentVersion !== whatsappVenueAuthorityMigrationVersion &&
    !isBadgeOrProfileSchema(status.currentVersion)
  )
    return { ready: false as const, reason: 'whatsapp_venue_schema_not_ready', migration };
  const runtime = await checkApiRuntimePreflight(pool);
  if (!runtime.ready)
    return { ready: false as const, reason: 'runtime_role_misconfigured', runtime };
  if (
    venueQrEnabled &&
    (status.currentVersion === venueDebugMigrationVersion ||
      status.currentVersion === telegramLearnerReviewMigrationVersion ||
      status.currentVersion === venueEntryGuidanceMigrationVersion ||
      status.currentVersion === venueReportingMigrationVersion ||
      status.currentVersion === venueAttendanceBadgesMigrationVersion ||
      status.currentVersion === practiceGuidanceMigrationVersion ||
      status.currentVersion === adminMcpMigrationVersion ||
      status.currentVersion === whatsappVenueAuthorityMigrationVersion ||
      isBadgeOrProfileSchema(status.currentVersion))
  ) {
    const capability = await checkVenueWindowReadiness(pool);
    if (!capability.ready)
      return { ready: false as const, reason: 'venue_feature_not_ready', capability };
  }
  // Keep startup capability semantics independent of lazy request dispatch.
  // QR-off remains zero entry probes.
  if (
    venueQrEnabled &&
    (status.currentVersion === venueEntryGuidanceMigrationVersion ||
      status.currentVersion === venueReportingMigrationVersion ||
      status.currentVersion === venueAttendanceBadgesMigrationVersion ||
      status.currentVersion === practiceGuidanceMigrationVersion ||
      status.currentVersion === adminMcpMigrationVersion ||
      status.currentVersion === whatsappVenueAuthorityMigrationVersion ||
      isBadgeOrProfileSchema(status.currentVersion))
  ) {
    const capability = await checkVenueEntryGuidanceReadiness(pool);
    if (!capability.ready)
      return { ready: false as const, reason: 'venue_feature_not_ready', capability };
  }
  const capabilities: (VenueSuiteFeature | 'debug')[] = [
    ...enabledFeatures,
    ...(venueDebugEnabled ? ['debug' as const] : [])
  ];
  for (const feature of capabilities) {
    const capability = await checkVenueFeatureReadiness(pool, feature);
    if (!capability.ready)
      return { ready: false as const, reason: 'venue_feature_not_ready', capability };
  }
  if (whatsappVenueEnabled) {
    const capability = await checkWhatsAppVenueReadiness(pool);
    if (!capability.ready)
      return { ready: false as const, reason: 'venue_feature_not_ready', capability };
    if (!venueQrEnabled) {
      const window = await checkVenueWindowReadiness(pool);
      if (!window.ready)
        return { ready: false as const, reason: 'venue_feature_not_ready', capability: window };
      const entry = await checkVenueEntryGuidanceReadiness(pool);
      if (!entry.ready)
        return { ready: false as const, reason: 'venue_feature_not_ready', capability: entry };
    }
  }
  if (isNfcEnabled()) {
    const nfc = await checkNfcFeatureReadiness(pool);
    if (!nfc.ready) return { ready: false as const, reason: nfc.reason, migration, runtime };
  }
  return { ready: true as const, migration, runtime };
};

export const buildApp = ({
  pool,
  logger,
  logStream,
  serviceVersion = 'development',
  adminAuth,
  adminMcp,
  telegramOnboarding,
  telegramLearnerReviewEnabled = false,
  line,
  whatsapp,
  whatsappVenue,
  venueQr,
  venueSuite = {},
  inviteTransports = {},
  websiteReporting
}: AppDependencies) => {
  const qr = venueQr ? validateVenueQrConfig(venueQr) : undefined;
  const suite = validateVenueSuiteConfig(venueSuite);
  const waVenue = whatsappVenue ? whatsappVenueConfigSchema.parse(whatsappVenue) : undefined;
  if (waVenue && !whatsapp) throw new Error('WhatsApp venue requires WhatsApp configuration');
  if (qr && !line) throw new Error('venue QR requires LINE configuration');
  if (suite.history && !line) throw new Error('venue history requires LINE configuration');
  if ((suite.management || suite.people) && !adminAuth)
    throw new Error('venue administration requires admin authentication');
  const guidance =
    qr || waVenue
      ? {
          resolveMode: createVenueEntryModeResolver(pool),
          availability: createVenueEntryAvailability(pool)
        }
      : undefined;
  const guidanceLookup: VenueGuidanceLookup | undefined = guidance
    ? async (requestId, code) => {
        const input = venueEntryCodeSchema.safeParse(code);
        if (!input.success) return { status: 400, body: { error: 'invalid_venue_entry_request' } };
        const mode = await guidance.resolveMode(requestId);
        if (mode === 'legacy') return { mode: 'legacy' };
        if (mode !== 'guided') return { status: 503, body: { error: 'venue_entry_unavailable' } };
        return guidance.availability(requestId, input.data);
      }
    : undefined;
  const enabledInviteTransports: InviteTransports = {
    ...(telegramOnboarding && inviteTransports.telegram
      ? { telegram: inviteTransports.telegram }
      : {}),
    ...(whatsapp && inviteTransports.whatsapp ? { whatsapp: inviteTransports.whatsapp } : {})
  };
  const registeredRoutes = new Set<string>();
  // Fastify has no public standalone logger constructor. Own this unlistened
  // helper explicitly and close it with the app; injected/disabled sinks need none.
  // Residual allocation: one helper instance (router/Avvio/server), never a socket.
  const loggerOwner =
    logger === undefined
      ? Fastify({
          logger: {
            level: process.env.LOG_LEVEL || 'info',
            redact: apiLogRedaction,
            ...(logStream ? { stream: logStream } : {})
          }
        })
      : undefined;
  const sink = logger === false ? undefined : (logger ?? loggerOwner?.log);
  // Replace lifecycle records with equivalent bounded events. Retain stream,
  // serializer and other framework diagnostics behind the same safe boundary.
  const incomingRequest: LogController['incomingRequest'] = (request, reply) => {
    request.log = request.log.child({ method: request.method, route: request.routeOptions.url });
    reply.log = request.log;
    request.log.info({ event: 'request_started' });
  };
  const requestCompleted: LogController['requestCompleted'] = (error, request, reply) => {
    request.log[error ? 'error' : 'info']({
      event: error ? 'request_failed' : 'request_completed',
      ...(error ? { err: error } : {}),
      statusCode: reply.statusCode,
      responseTime: reply.elapsedTime
    });
  };
  const app = Fastify({
    ...(sink ? { loggerInstance: createPrivacyLogger(sink, registeredRoutes) } : { logger: false }),
    logController: Object.assign(new LogController(), {
      incomingRequest,
      requestCompleted,
      // onError emits the equivalent request_failed; completion covers 404s.
      defaultErrorLog: () => {},
      routeNotFound: () => {}
    }),
    genReqId: (request) => {
      const incoming = request.headers['x-request-id'];
      return isLogRequestId(incoming) ? incoming : crypto.randomUUID();
    }
  });

  if (loggerOwner)
    app.addHook('onClose', async () => {
      await loggerOwner.close();
    });
  if (Object.keys(suite).length > 0 || qr?.debug || waVenue)
    app.addHook('onReady', async () => {
      const readiness = await checkStartupReadiness(
        pool,
        qr?.enabled === true,
        suite,
        qr?.debug?.enabled === true,
        waVenue?.enabled === true
      );
      if (!readiness.ready) throw new Error('venue suite readiness failed');
    });
  const errorResponses = new WeakMap<FastifyReply, SafeErrorResponse>();
  app.addHook('onRoute', (route) => {
    registeredRoutes.add(route.url);
  });
  app.addHook('onError', (request, reply, error, done) => {
    const response = safeErrorResponse(error, reply.statusCode);
    errorResponses.set(reply, response);
    const { statusCode } = response;
    request.log[statusCode >= 500 ? 'error' : 'info']({
      event: 'request_failed',
      err: error,
      statusCode
    });
    done();
  });

  app.setErrorHandler((error, _request, reply) => {
    const response = errorResponses.get(reply) ?? safeErrorResponse(error, reply.statusCode);
    if (response.retryAfter !== undefined) reply.header('retry-after', response.retryAfter);
    // Intentional compatibility boundary: error bodies bypass route schemas and
    // custom reply serializers. Those may themselves throw sensitive errors; no
    // original Error/accessor/toJSON/non-Error payload reaches Fastify's fallback.
    // Genuine bounded scalar 4xx Error fields and exact consent mappings survive;
    // ambiguous accessors fail closed and non-Error 4xx bodies become generic.
    reply.serializer(() => response.payload);
    return reply
      .code(response.statusCode)
      .type('application/json; charset=utf-8')
      .send(response.payload);
  });

  app.addHook('onSend', (request, reply, payload, done) => {
    void reply.header('x-request-id', request.id);
    // Public legal documents select their language by URL, without reading or persisting preferences.
    if (request.routeOptions.url === '/privacy-policy') return done(null, payload);
    const body = request.body;
    const requested =
      typeof body === 'object' && body !== null && 'locale' in body ? body.locale : undefined;
    const locale = isLocale(requested)
      ? requested
      : resolveLocale(
          request.query,
          request.headers.cookie,
          request.url.startsWith('/admin/') ? adminLocaleCookie : undefined
        );
    const query = request.query;
    const explicit =
      typeof query === 'object' && query !== null && 'lang' in query ? query.lang : undefined;
    if (isLocale(explicit) && String(reply.getHeader('content-type') ?? '').includes('text/html')) {
      const name = request.url.startsWith('/admin/') ? adminLocaleCookie : learnerLocaleCookie;
      const existing = reply.getHeader('set-cookie');
      const cookies = Array.isArray(existing) ? existing : existing ? [String(existing)] : [];
      if (!cookies.some((cookie) => cookie.startsWith(name + '='))) {
        const value = name + '=' + explicit + '; Path=/; Max-Age=31536000; Secure; SameSite=Lax';
        reply.header('set-cookie', cookies.length ? [...cookies, value] : value);
      }
    }
    if (
      locale === 'zh_CN' &&
      typeof payload === 'string' &&
      String(reply.getHeader('content-type') ?? '').includes('application/json')
    ) {
      try {
        const data: unknown = JSON.parse(payload);
        return done(null, JSON.stringify(localizeSystemLabels(locale, data)));
      } catch {
        return done(null, payload);
      }
    }
    done(null, payload);
  });

  app.get('/health/live', () => ({
    ok: true,
    service: 'qigong-public-api',
    version: serviceVersion
  }));

  app.get('/health/ready', async (request, reply) => {
    try {
      await pool.query('SELECT 1');
      const readiness = await checkStartupReadiness(
        pool,
        qr?.enabled === true,
        suite,
        qr?.debug?.enabled === true,
        waVenue?.enabled === true
      );
      if (!readiness.ready) return reply.code(503).send({ ok: false, ...readiness });
      return { ok: true, ...readiness };
    } catch (error) {
      request.log.error({ event: 'readiness_failed', err: error, statusCode: 503 });
      return reply.code(503).send({ ok: false, reason: 'database_unavailable' });
    }
  });

  registerVenueEntry(
    app,
    line?.liffId,
    suite.management ? (requestId, code) => lookupManagedVenue(pool, requestId, code) : undefined,
    guidanceLookup,
    waVenue?.enabled === true
  );
  registerLearnerHelpPages(app);
  registerPublicPrivacyPage(app, pool);
  registerLearnerPrivacyRoutes(app, pool);
  registerExternalJournalRoutes(app, pool);
  registerGuidanceImageRoutes(app, pool);
  registerNfcFeature(app, pool, registerFieldCheckinRoutes);
  if (adminAuth)
    registerAdminRoutes(
      app,
      pool,
      adminAuth,
      line?.liffId,
      enabledInviteTransports,
      qr,
      suite,
      telegramLearnerReviewEnabled,
      adminMcp?.inviteRevealKey
    );
  if (adminMcp?.enabled === true)
    app.register(adminMcpRoutes, {
      pool,
      verifier: adminMcp.verifier,
      allowedOrigins: adminMcp.allowedOrigins ?? ['https://checkin.baiyinqigong.org'],
      enabledTools: adminMcp.enabledTools ?? adminMcpImplementedReadTools,
      campaignStatus:
        adminMcp.campaignStatus ?? ((campaign) => (campaign.isActive ? 'published' : 'archived')),
      ...(adminMcp.resourceMetadata ? { resourceMetadata: adminMcp.resourceMetadata } : {}),
      ...(adminMcp.writeEnabled ? { writeEnabled: true } : {}),
      ...(adminMcp.publicOrigin ? { publicOrigin: adminMcp.publicOrigin } : {}),
      ...(adminMcp.inviteRevealKey ? { inviteRevealKey: adminMcp.inviteRevealKey } : {}),
      ...(line?.liffId ? { lineLiffId: line.liffId } : {}),
      inviteTransports: enabledInviteTransports
    });
  if (telegramOnboarding)
    registerTelegramOnboarding(
      app,
      pool,
      { ...telegramOnboarding, learnerReviewEnabled: telegramLearnerReviewEnabled },
      enabledInviteTransports.telegram
    );
  if (line) {
    registerLineOnboarding(
      app,
      pool,
      line,
      qr?.enabled === true,
      suite.history?.enabled === true,
      qr?.debug ? { venueCode: qr.debug.venueCode, expiresAt: qr.debug.expiresAt } : undefined,
      guidanceLookup
    );
    if (suite.history)
      registerVenueHistoryRoutes(app, pool, {
        publicOrigin: suite.history.publicOrigin,
        loginChannelId: line.loginChannelId,
        ...(line.verifyIdentity ? { verifyIdentity: line.verifyIdentity } : {})
      });
    if (qr) {
      registerVenueQrCheckinRoutes(app, pool, line, qr);
      if (guidance)
        registerVenueEntryGuidanceRoutes(app, pool, line, qr.publicOrigin, {
          resolveMode: guidance.resolveMode
        });
    }
  }
  if (waVenue) {
    registerWhatsAppVenueRoutes(app, pool, { enabled: true, publicOrigin: waVenue.publicOrigin });
    registerWhatsAppVenuePages(app, pool, waVenue);
  }
  if (whatsapp)
    registerWhatsAppOnboarding(
      app,
      pool,
      whatsapp,
      enabledInviteTransports.whatsapp,
      waVenue?.enabled === true
    );
  if (websiteReporting) registerWebsiteReportingRoutes(app, websiteReporting);

  return app;
};
