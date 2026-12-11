import { z } from "zod";
import { createArtistSchema, updateArtistSchema } from "./artist.schema";
import {
  CreateScheduleSchema,
  ResolveSubstitutionSchema,
  UpdateAssignmentStatusSchema,
  UpdateScheduleSchema,
} from "./schedule.validator";
import { createSongSchema, songTagBatchSchema, songTagChangeSchema, updateSongSchema } from "./song.schema";
import { worshipDateSchema, worshipOrderSchema } from "./worshipOrder.schema";

export const SYNC_COLLECTIONS = [
  "song",
  "artist",
  "songTag",
  "ministry",
  "schedule",
  "worshipOrder",
  "instrument",
  "member",
  "notification",
] as const;

export const syncCollectionSchema = z.enum(SYNC_COLLECTIONS);

const dateOnlySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Data deve usar formato YYYY-MM-DD")
  .refine((value) => {
    const parsed = new Date(`${value}T12:00:00Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }, "Data inválida");

export const syncBootstrapSchema = z
  .object({
    collections: z.array(syncCollectionSchema).min(1, "Informe ao menos uma coleção").max(10),
    ministryIds: z.array(z.string().uuid("ID do ministério inválido")).max(100).optional(),
    dateFrom: dateOnlySchema.optional(),
    dateTo: dateOnlySchema.optional(),
    pageToken: z.string().min(1).max(4096).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(100),
  })
  .refine(
    (value) => !value.dateFrom || !value.dateTo || value.dateFrom <= value.dateTo,
    "A data inicial não pode ser posterior à data final",
  );

export const syncChangesQuerySchema = z.object({
  cursor: z.string().min(1, "Cursor obrigatório").max(4096),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export const syncCommandSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("artist.create"),
    id: z.string().uuid("ID do artista inválido"),
    payload: createArtistSchema,
  }),
  z.object({
    type: z.literal("artist.update"),
    id: z.string().uuid("ID do artista inválido"),
    payload: updateArtistSchema,
  }),
  z.object({
    type: z.literal("song.create"),
    id: z.string().uuid("ID da música inválido"),
    payload: createSongSchema,
  }),
  z.object({
    type: z.literal("song.update"),
    id: z.string().uuid("ID da música inválido"),
    payload: updateSongSchema,
  }),
  z.object({
    type: z.literal("song.delete"),
    id: z.string().uuid("ID da música inválido"),
  }),
  z.object({
    type: z.literal("song.tag.change"),
    id: z.string().uuid("ID da música inválido"),
    payload: songTagChangeSchema,
  }),
  z.object({
    type: z.literal("song.tags.batch"),
    payload: songTagBatchSchema,
  }),
  z.object({
    type: z.literal("schedule.create"),
    id: z.string().uuid("ID da escala inválido"),
    payload: CreateScheduleSchema,
  }),
  z.object({
    type: z.literal("schedule.update"),
    id: z.string().uuid("ID da escala inválido"),
    payload: UpdateScheduleSchema,
  }),
  z.object({
    type: z.literal("schedule.delete"),
    id: z.string().uuid("ID da escala inválido"),
  }),
  z.object({
    type: z.literal("schedule.assignment.respond"),
    scheduleId: z.string().uuid("ID da escala inválido"),
    assignmentId: z.string().uuid("ID da atribuição inválido"),
    payload: UpdateAssignmentStatusSchema,
  }),
  z.object({
    type: z.literal("schedule.substitution.resolve"),
    scheduleId: z.string().uuid("ID da escala inválido"),
    assignmentId: z.string().uuid("ID da atribuição inválido"),
    payload: ResolveSubstitutionSchema,
  }),
  z.object({
    type: z.literal("worshipOrder.save"),
    date: worshipDateSchema,
    payload: worshipOrderSchema,
  }),
]);

export const syncOperationSchema = z.object({
  operationId: z.string().uuid("operationId inválido"),
  dependsOn: z.array(z.string().uuid("Dependência inválida")).max(25).default([]),
  baseRevisions: z.record(z.string().min(1).max(128), z.string().min(1).max(32)).default({}),
  baseSnapshot: z.record(z.string(), z.unknown()).optional(),
  command: syncCommandSchema,
});

export const syncOperationsBatchSchema = z.object({
  operations: z.array(syncOperationSchema).min(1).max(25),
});

export const syncConflictsListSchema = z.object({
  status: z.enum(["OPEN", "RESOLVED", "ALL"]).default("OPEN"),
  resourceType: z.string().trim().max(50).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const syncConflictIdParamSchema = z.object({
  id: z.string().uuid("ID do conflito inválido"),
});

export const syncConflictResolveSchema = z.object({
  resolutionId: z.string().uuid("resolutionId inválido"),
  expectedConflictRevision: z.coerce.number().int().min(1),
  expectedServerRevisions: z.record(z.string().min(1).max(128), z.string().min(1).max(32)),
  decision: z.enum(["keep_current", "apply_proposal", "apply_merge"]),
  mergedPayload: z.record(z.string(), z.unknown()).optional(),
  recreateDeleted: z.boolean().optional(),
  note: z.string().trim().max(500).optional(),
});

export type SyncBootstrapInput = z.infer<typeof syncBootstrapSchema>;
export type SyncChangesQueryInput = z.infer<typeof syncChangesQuerySchema>;
export type SyncCommandInput = z.infer<typeof syncCommandSchema>;
export type SyncOperationInput = z.infer<typeof syncOperationSchema>;
export type SyncOperationsBatchInput = z.infer<typeof syncOperationsBatchSchema>;
export type SyncConflictsListInput = z.infer<typeof syncConflictsListSchema>;
export type SyncConflictResolveInput = z.infer<typeof syncConflictResolveSchema>;
