import { Prisma, SyncChangeOperation } from "@prisma/client";
import { prisma } from "./prismaClient";
import { recordSyncChanges } from "../services/sync/syncJournal";

export const artistSelect = {
  id: true,
  name: true,
  imageUrl: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.ArtistSelect;

export class ArtistRepository {
  constructor(private readonly tenantId: string) {}

  findMatching(normalizedSearch: string) {
    return prisma.artist.findMany({
      where: {
        tenantId: this.tenantId,
        ...(normalizedSearch ? { normalizedName: { contains: normalizedSearch } } : {}),
      },
      select: { ...artistSelect, normalizedName: true },
      orderBy: { name: "asc" },
      take: 1000,
    });
  }

  findById(id: string) {
    return prisma.artist.findFirst({ where: { id, tenantId: this.tenantId }, select: artistSelect });
  }

  create(name: string, normalizedName: string, imageUrl: string | null) {
    return prisma.$transaction(async (tx) => {
      const created = await tx.artist.create({
        data: { name, normalizedName, imageUrl, tenantId: this.tenantId },
        select: { ...artistSelect, syncRevision: true },
      });
      const { syncRevision, ...artist } = created;
      await recordSyncChanges(tx, this.tenantId, [{
        collection: "artist",
        resourceId: artist.id,
        operation: SyncChangeOperation.UPSERT,
        revision: syncRevision,
      }]);
      return artist;
    });
  }

  async update(id: string, data: { name?: string; normalizedName?: string; imageUrl?: string | null }) {
    return prisma.$transaction(async (tx) => {
      const result = await tx.artist.updateMany({
        where: { id, tenantId: this.tenantId },
        data: { ...data, syncRevision: { increment: 1 } },
      });
      if (!result.count) return null;
      const updated = await tx.artist.findFirst({
        where: { id, tenantId: this.tenantId },
        select: { ...artistSelect, syncRevision: true },
      });
      if (!updated) return null;
      const { syncRevision, ...artist } = updated;
      await recordSyncChanges(tx, this.tenantId, [{
        collection: "artist",
        resourceId: artist.id,
        operation: SyncChangeOperation.UPSERT,
        revision: syncRevision,
      }]);
      return artist;
    });
  }
}
