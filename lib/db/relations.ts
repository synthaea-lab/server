import { relations } from "drizzle-orm/relations";
import {
  agents,
  agentHealth,
  tenants,
  decoyTokens,
  detections,
  cases,
  fleetCases,
  fleetCaseEntities,
  caseNarratives,
  auditLogs,
  corpusVersions,
  corpusSamples,
  contentReleases,
  prevalenceSightings,
  ingestStats,
  authUser,
  authAccount,
  authOrganization,
  authMember,
  authInvitation,
  hunts,
  huntRuns,
  notifications,
  notificationChannels,
  commonSetSnapshots,
  lakeBatches,
  binaryReleases,
  authSession,
  notificationStates,
} from "@/lib/db/schema";

export const agentHealthRelations = relations(agentHealth, ({ one }) => ({
  agent: one(agents, {
    fields: [agentHealth.agentId],
    references: [agents.id],
  }),
}));

export const agentsRelations = relations(agents, ({ one, many }) => ({
  agentHealths: many(agentHealth),
  decoyTokens: many(decoyTokens),
  tenant: one(tenants, {
    fields: [agents.tenantId],
    references: [tenants.id],
  }),
}));

export const decoyTokensRelations = relations(decoyTokens, ({ one }) => ({
  tenant: one(tenants, {
    fields: [decoyTokens.tenantId],
    references: [tenants.id],
  }),
  agent: one(agents, {
    fields: [decoyTokens.agentId],
    references: [agents.id],
  }),
}));

export const tenantsRelations = relations(tenants, ({ many }) => ({
  decoyTokens: many(decoyTokens),
  detections: many(detections),
  cases: many(cases),
  fleetCases: many(fleetCases),
  caseNarratives: many(caseNarratives),
  auditLogs: many(auditLogs),
  corpusVersions: many(corpusVersions),
  corpusSamples: many(corpusSamples),
  contentReleases: many(contentReleases),
  prevalenceSightings: many(prevalenceSightings),
  ingestStats: many(ingestStats),
  hunts: many(hunts),
  huntRuns: many(huntRuns),
  notifications: many(notifications),
  commonSetSnapshots: many(commonSetSnapshots),
  lakeBatches: many(lakeBatches),
  notificationChannels: many(notificationChannels),
  agents: many(agents),
  binaryReleases: many(binaryReleases),
}));

export const detectionsRelations = relations(detections, ({ one }) => ({
  tenant: one(tenants, {
    fields: [detections.tenantId],
    references: [tenants.id],
  }),
  case: one(cases, {
    fields: [detections.caseId],
    references: [cases.id],
  }),
  fleetCase: one(fleetCases, {
    fields: [detections.fleetCaseId],
    references: [fleetCases.id],
  }),
}));

export const casesRelations = relations(cases, ({ one, many }) => ({
  detections: many(detections),
  tenant: one(tenants, {
    fields: [cases.tenantId],
    references: [tenants.id],
  }),
  caseNarratives: many(caseNarratives),
}));

export const fleetCasesRelations = relations(fleetCases, ({ one, many }) => ({
  detections: many(detections),
  tenant: one(tenants, {
    fields: [fleetCases.tenantId],
    references: [tenants.id],
  }),
  fleetCaseEntities: many(fleetCaseEntities),
}));

export const fleetCaseEntitiesRelations = relations(fleetCaseEntities, ({ one }) => ({
  fleetCase: one(fleetCases, {
    fields: [fleetCaseEntities.fleetCaseId],
    references: [fleetCases.id],
  }),
}));

export const caseNarrativesRelations = relations(caseNarratives, ({ one }) => ({
  tenant: one(tenants, {
    fields: [caseNarratives.tenantId],
    references: [tenants.id],
  }),
  case: one(cases, {
    fields: [caseNarratives.caseId],
    references: [cases.id],
  }),
}));

export const auditLogsRelations = relations(auditLogs, ({ one }) => ({
  tenant: one(tenants, {
    fields: [auditLogs.tenantId],
    references: [tenants.id],
  }),
}));

export const corpusVersionsRelations = relations(corpusVersions, ({ one, many }) => ({
  tenant: one(tenants, {
    fields: [corpusVersions.tenantId],
    references: [tenants.id],
  }),
  corpusSamples: many(corpusSamples),
}));

export const corpusSamplesRelations = relations(corpusSamples, ({ one }) => ({
  tenant: one(tenants, {
    fields: [corpusSamples.tenantId],
    references: [tenants.id],
  }),
  corpusVersion: one(corpusVersions, {
    fields: [corpusSamples.corpusVersionId],
    references: [corpusVersions.id],
  }),
}));

export const contentReleasesRelations = relations(contentReleases, ({ one }) => ({
  tenant: one(tenants, {
    fields: [contentReleases.tenantId],
    references: [tenants.id],
  }),
}));

export const prevalenceSightingsRelations = relations(prevalenceSightings, ({ one }) => ({
  tenant: one(tenants, {
    fields: [prevalenceSightings.tenantId],
    references: [tenants.id],
  }),
}));

export const ingestStatsRelations = relations(ingestStats, ({ one }) => ({
  tenant: one(tenants, {
    fields: [ingestStats.tenantId],
    references: [tenants.id],
  }),
}));

export const authAccountRelations = relations(authAccount, ({ one }) => ({
  authUser: one(authUser, {
    fields: [authAccount.userId],
    references: [authUser.id],
  }),
}));

export const authUserRelations = relations(authUser, ({ many }) => ({
  authAccounts: many(authAccount),
  authMembers: many(authMember),
  authInvitations: many(authInvitation),
  authSessions: many(authSession),
}));

export const authMemberRelations = relations(authMember, ({ one }) => ({
  authOrganization: one(authOrganization, {
    fields: [authMember.organizationId],
    references: [authOrganization.id],
  }),
  authUser: one(authUser, {
    fields: [authMember.userId],
    references: [authUser.id],
  }),
}));

export const authOrganizationRelations = relations(authOrganization, ({ many }) => ({
  authMembers: many(authMember),
  authInvitations: many(authInvitation),
}));

export const authInvitationRelations = relations(authInvitation, ({ one }) => ({
  authOrganization: one(authOrganization, {
    fields: [authInvitation.organizationId],
    references: [authOrganization.id],
  }),
  authUser: one(authUser, {
    fields: [authInvitation.inviterId],
    references: [authUser.id],
  }),
}));

export const huntsRelations = relations(hunts, ({ one, many }) => ({
  tenant: one(tenants, {
    fields: [hunts.tenantId],
    references: [tenants.id],
  }),
  huntRuns: many(huntRuns),
}));

export const huntRunsRelations = relations(huntRuns, ({ one }) => ({
  hunt: one(hunts, {
    fields: [huntRuns.huntId],
    references: [hunts.id],
  }),
  tenant: one(tenants, {
    fields: [huntRuns.tenantId],
    references: [tenants.id],
  }),
}));

export const notificationsRelations = relations(notifications, ({ one }) => ({
  tenant: one(tenants, {
    fields: [notifications.tenantId],
    references: [tenants.id],
  }),
  notificationChannel: one(notificationChannels, {
    fields: [notifications.channelId],
    references: [notificationChannels.id],
  }),
}));

export const notificationChannelsRelations = relations(notificationChannels, ({ one, many }) => ({
  notifications: many(notifications),
  tenant: one(tenants, {
    fields: [notificationChannels.tenantId],
    references: [tenants.id],
  }),
  notificationStates: many(notificationStates),
}));

export const commonSetSnapshotsRelations = relations(commonSetSnapshots, ({ one }) => ({
  tenant: one(tenants, {
    fields: [commonSetSnapshots.tenantId],
    references: [tenants.id],
  }),
}));

export const lakeBatchesRelations = relations(lakeBatches, ({ one }) => ({
  tenant: one(tenants, {
    fields: [lakeBatches.tenantId],
    references: [tenants.id],
  }),
}));

export const binaryReleasesRelations = relations(binaryReleases, ({ one }) => ({
  tenant: one(tenants, {
    fields: [binaryReleases.tenantId],
    references: [tenants.id],
  }),
}));

export const authSessionRelations = relations(authSession, ({ one }) => ({
  authUser: one(authUser, {
    fields: [authSession.userId],
    references: [authUser.id],
  }),
}));

export const notificationStatesRelations = relations(notificationStates, ({ one }) => ({
  notificationChannel: one(notificationChannels, {
    fields: [notificationStates.channelId],
    references: [notificationChannels.id],
  }),
}));
