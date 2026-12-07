import { Prisma, SyncChangeOperation } from "@prisma/client";
import { prisma } from "./prismaClient";
import { CreateInstrumentInput, UpdateInstrumentInput } from "../validators/instrument.schema";
import { recordSyncChanges } from "../services/sync/syncJournal";

const instrumentSelect = {
  id: true,
  name: true,
  colorHex: true,
  iconKey: true,
} satisfies Prisma.InstrumentSelect;

export class InstrumentRepository {
  constructor(private readonly tenantId: string) {}

  findAll() {
    return prisma.instrument.findMany({
      where: { tenantId: this.tenantId },
      select: instrumentSelect,
      orderBy: { name: "asc" },
    });
  }

  findById(id: string) {
    return prisma.instrument.findFirst({
      where: { id, tenantId: this.tenantId },
      select: instrumentSelect,
    });
  }

  create(data: CreateInstrumentInput) {
    return prisma.$transaction(async (tx) => {
      const created = await tx.instrument.create({
        data: {
          name: data.name,
          colorHex: data.colorHex ?? null,
          iconKey: data.iconKey ?? null,
          tenantId: this.tenantId,
        },
        select: { ...instrumentSelect, syncRevision: true },
      });
      const { syncRevision, ...instrument } = created;
      await recordSyncChanges(tx, this.tenantId, [{
        collection: "instrument",
        resourceId: instrument.id,
        operation: SyncChangeOperation.UPSERT,
        revision: syncRevision,
      }]);
      return instrument;
    });
  }

  async update(id: string, data: UpdateInstrumentInput) {
    return prisma.$transaction(async (tx) => {
      const result = await tx.instrument.updateMany({
        where: { id, tenantId: this.tenantId },
        data: {
          ...(data.name !== undefined ? { name: data.name } : {}),
          ...(data.iconKey !== undefined ? { iconKey: data.iconKey } : {}),
          ...(data.colorHex !== undefined ? { colorHex: data.colorHex } : {}),
          syncRevision: { increment: 1 },
        },
      });

      if (result.count === 0) {
        return null;
      }

      const updated = await tx.instrument.findFirst({
        where: { id, tenantId: this.tenantId },
        select: { ...instrumentSelect, syncRevision: true },
      });
      if (!updated) return null;
      const { syncRevision, ...instrument } = updated;
      await recordSyncChanges(tx, this.tenantId, [{
        collection: "instrument",
        resourceId: instrument.id,
        operation: SyncChangeOperation.UPSERT,
        revision: syncRevision,
      }]);
      return instrument;
    });
  }

  async delete(id: string) {
    return prisma.$transaction(async (tx) => {
      const existing = await tx.instrument.findFirst({
        where: { id, tenantId: this.tenantId },
        select: { ...instrumentSelect, syncRevision: true },
      });
      if (!existing) {
        return null;
      }

      const result = await tx.instrument.deleteMany({
        where: { id, tenantId: this.tenantId },
      });
      if (result.count === 0) return null;

      const { syncRevision, ...instrument } = existing;
      await recordSyncChanges(tx, this.tenantId, [{
        collection: "instrument",
        resourceId: instrument.id,
        operation: SyncChangeOperation.REMOVE,
        revision: syncRevision + 1,
      }]);

      return instrument;
    });
  }
}
