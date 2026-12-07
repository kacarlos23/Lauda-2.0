import { Request, Response } from "express";
import { BaseController } from "./BaseController";
import { ForbiddenError } from "../errors/AppError";
import { SyncBootstrapService } from "../services/sync/syncBootstrapService";
import { SyncConflictService } from "../services/sync/syncConflictService";
import type { SyncActor } from "../services/sync/syncCursor";
import { SyncOperationsService } from "../services/sync/syncOperationsService";
import {
  syncBootstrapSchema,
  syncChangesQuerySchema,
  syncConflictIdParamSchema,
  syncConflictResolveSchema,
  syncConflictsListSchema,
  syncOperationsBatchSchema,
} from "../validators/sync.schema";

export class SyncController extends BaseController {
  private readonly bootstrapService = new SyncBootstrapService();
  private readonly operationsService = new SyncOperationsService();
  private readonly conflictService = new SyncConflictService();

  private actor(req: Request): SyncActor {
    if (!req.user?.tenantId) {
      throw new ForbiddenError("Sincronização offline está disponível apenas no contexto de uma igreja");
    }
    return {
      id: req.user.id,
      role: req.user.role,
      tenantId: req.user.tenantId,
      permissions: req.user.permissions,
    };
  }

  async bootstrap(req: Request, res: Response): Promise<void> {
    const input = syncBootstrapSchema.parse(req.body);
    this.handleSuccess(res, await this.bootstrapService.bootstrap(this.actor(req), input));
  }

  async changes(req: Request, res: Response): Promise<void> {
    const input = syncChangesQuerySchema.parse(req.query);
    this.handleSuccess(res, await this.bootstrapService.changes(this.actor(req), input));
  }

  async operations(req: Request, res: Response): Promise<void> {
    const input = syncOperationsBatchSchema.parse(req.body);
    this.handleSuccess(res, await this.operationsService.applyBatch(this.actor(req), input));
  }

  async listConflicts(req: Request, res: Response): Promise<void> {
    const query = syncConflictsListSchema.parse(req.query);
    this.handleSuccess(res, await this.conflictService.list(this.actor(req), query));
  }

  async getConflict(req: Request, res: Response): Promise<void> {
    const { id } = syncConflictIdParamSchema.parse(req.params);
    this.handleSuccess(res, await this.conflictService.get(this.actor(req), id));
  }

  async resolveConflict(req: Request, res: Response): Promise<void> {
    const { id } = syncConflictIdParamSchema.parse(req.params);
    const input = syncConflictResolveSchema.parse(req.body);
    this.handleSuccess(res, await this.conflictService.resolve(this.actor(req), id, input));
  }
}
