import { eventRouter } from "@/app/events/eventRouter";
import { Fastify } from "../types";
import { z } from "zod";
import { db, getPGlite } from "@/storage/db";
import { log } from "@/utils/log";
import { randomKeyNaked } from "@/utils/randomKeyNaked";
import { allocateUserSeq } from "@/storage/seq";
import { buildNewMachineUpdate, buildUpdateMachineUpdate } from "@/app/events/eventRouter";

// PGlite does not support Prisma Bytes type correctly on read
// Prisma adapter throws "Inconsistent column data" when reading bytea columns from PGlite
// Workaround: exclude from Prisma select and read via raw SQL separately
const isPGlite = !!process.env.PGLITE_DIR;

// Shared select - always exclude dataEncryptionKey in PGlite (read it via raw SQL instead)
const machineSelect = {
    id: true, accountId: true, metadata: true, metadataVersion: true,
    daemonState: true, daemonStateVersion: true,
    dataEncryptionKey: !isPGlite,
    active: true, lastActiveAt: true, createdAt: true, updatedAt: true, seq: true,
};

/**
 * Read dataEncryptionKey from PGlite using raw SQL (bypasses Prisma Bytes bug).
 * Returns base64 string or null.
 */
async function readPGliteDEK(machineId: string): Promise<string | null> {
    const pg = getPGlite();
    if (!pg) return null;
    const result = await pg.query<{ dek: string | null }>(
        `SELECT encode("dataEncryptionKey", 'base64') as dek FROM "Machine" WHERE id = $1`,
        [machineId]
    );
    // PostgreSQL encode('base64') wraps at 76 chars - strip newlines
    return result.rows[0]?.dek?.replace(/\n/g, '') ?? null;
}

/**
 * Read dataEncryptionKey for multiple machines from PGlite.
 */
async function readPGliteDEKs(machineIds: string[]): Promise<Map<string, string | null>> {
    const pg = getPGlite();
    if (!pg || machineIds.length === 0) return new Map();
    const placeholders = machineIds.map((_, i) => `$${i + 1}`).join(',');
    const result = await pg.query<{ id: string, dek: string | null }>(
        `SELECT id, encode("dataEncryptionKey", 'base64') as dek FROM "Machine" WHERE id IN (${placeholders})`,
        machineIds
    );
    return new Map(result.rows.map(r => [r.id, r.dek?.replace(/\n/g, '') ?? null]));
}

/** Get dataEncryptionKey as base64 from a Prisma result or PGlite raw SQL */
function getDEKFromPrisma(machine: any): string | null {
    if (!isPGlite && 'dataEncryptionKey' in machine && machine.dataEncryptionKey) {
        return Buffer.from(machine.dataEncryptionKey as Uint8Array).toString('base64');
    }
    return null;
}

export function machinesRoutes(app: Fastify) {
    app.post('/v1/machines', {
        preHandler: app.authenticate,
        schema: {
            body: z.object({
                id: z.string(),
                metadata: z.string(), // Encrypted metadata
                daemonState: z.string().optional(), // Encrypted daemon state
                dataEncryptionKey: z.string().nullish()
            })
        }
    }, async (request, reply) => {
        const userId = request.userId;
        const { id, metadata, daemonState, dataEncryptionKey } = request.body;

        // Check if machine exists (like sessions do)
        const machine = await db.machine.findFirst({
            where: {
                accountId: userId,
                id: id
            },
            select: machineSelect,
        });

        if (machine) {
            // Machine exists - return it (and backfill dataEncryptionKey if missing)
            log({ module: 'machines', machineId: id, userId }, 'Found existing machine');

            let dek = getDEKFromPrisma(machine);

            // PGlite: read dek via raw SQL
            if (isPGlite) {
                dek = await readPGliteDEK(id);
            }

            // Backfill dataEncryptionKey if it was NULL but client provides one
            if (!dek && dataEncryptionKey) {
                log({ module: 'machines', machineId: id }, 'Backfilling dataEncryptionKey');
                await db.machine.update({
                    where: { id },
                    data: { dataEncryptionKey: Buffer.from(dataEncryptionKey, 'base64') },
                    select: { id: true },
                });
                dek = dataEncryptionKey;
            }

            return reply.send({
                machine: {
                    id: machine.id,
                    metadata: machine.metadata,
                    metadataVersion: machine.metadataVersion,
                    daemonState: machine.daemonState,
                    daemonStateVersion: machine.daemonStateVersion,
                    dataEncryptionKey: dek,
                    active: machine.active,
                    activeAt: machine.lastActiveAt.getTime(),
                    createdAt: machine.createdAt.getTime(),
                    updatedAt: machine.updatedAt.getTime()
                }
            });
        } else {
            // Create new machine
            log({ module: 'machines', machineId: id, userId }, 'Creating new machine');

            const newMachine = await db.machine.create({
                data: {
                    id,
                    accountId: userId,
                    metadata,
                    metadataVersion: 1,
                    daemonState: daemonState || null,
                    daemonStateVersion: daemonState ? 1 : 0,
                    dataEncryptionKey: dataEncryptionKey ? Buffer.from(dataEncryptionKey, 'base64') : undefined,
                    active: false,
                },
                select: machineSelect, // Exclude dataEncryptionKey in PGlite to avoid read error
            });

            // Emit both new-machine and update-machine events for backward compatibility
            const updSeq1 = await allocateUserSeq(userId);
            const updSeq2 = await allocateUserSeq(userId);

            // Build new-machine event - use original dataEncryptionKey from request (avoids PGlite read issue)
            const dekBuffer = dataEncryptionKey ? Buffer.from(dataEncryptionKey, 'base64') : null;
            const newMachinePayload = buildNewMachineUpdate({
                ...newMachine,
                dataEncryptionKey: dekBuffer as Uint8Array | null,
            }, updSeq1, randomKeyNaked(12));
            eventRouter.emitUpdate({
                userId,
                payload: newMachinePayload,
                recipientFilter: { type: 'user-scoped-only' }
            });

            // Emit update-machine event for backward compatibility (without dataEncryptionKey)
            const machineMetadata = {
                version: 1,
                value: metadata
            };
            const updatePayload = buildUpdateMachineUpdate(newMachine.id, updSeq2, randomKeyNaked(12), machineMetadata);
            eventRouter.emitUpdate({
                userId,
                payload: updatePayload,
                recipientFilter: { type: 'machine-scoped-only', machineId: newMachine.id }
            });

            return reply.send({
                machine: {
                    id: newMachine.id,
                    metadata: newMachine.metadata,
                    metadataVersion: newMachine.metadataVersion,
                    daemonState: newMachine.daemonState,
                    daemonStateVersion: newMachine.daemonStateVersion,
                    dataEncryptionKey: dataEncryptionKey || null,
                    active: newMachine.active,
                    activeAt: newMachine.lastActiveAt.getTime(),  // Return as activeAt for API consistency
                    createdAt: newMachine.createdAt.getTime(),
                    updatedAt: newMachine.updatedAt.getTime()
                }
            });
        }
    });


    // Machines API
    app.get('/v1/machines', {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        const userId = request.userId;

        const machines = await db.machine.findMany({
            where: { accountId: userId },
            orderBy: { lastActiveAt: 'desc' },
            select: machineSelect,
        });

        // PGlite: batch-read dataEncryptionKeys via raw SQL
        const dekMap = isPGlite
            ? await readPGliteDEKs(machines.map(m => m.id))
            : null;

        return machines.map(m => {
            const dek = dekMap
                ? (dekMap.get(m.id) ?? null)
                : getDEKFromPrisma(m);
            return {
                id: m.id,
                metadata: m.metadata,
                metadataVersion: m.metadataVersion,
                daemonState: m.daemonState,
                daemonStateVersion: m.daemonStateVersion,
                dataEncryptionKey: dek,
                seq: m.seq,
                active: m.active,
                activeAt: m.lastActiveAt.getTime(),
                createdAt: m.createdAt.getTime(),
                updatedAt: m.updatedAt.getTime()
            };
        });
    });

    // GET /v1/machines/:id - Get single machine by ID
    app.get('/v1/machines/:id', {
        preHandler: app.authenticate,
        schema: {
            params: z.object({
                id: z.string()
            })
        }
    }, async (request, reply) => {
        const userId = request.userId;
        const { id } = request.params;

        const machine = await db.machine.findFirst({
            where: {
                accountId: userId,
                id: id
            },
            select: machineSelect,
        });

        if (!machine) {
            return reply.code(404).send({ error: 'Machine not found' });
        }

        let dek = getDEKFromPrisma(machine);
        if (isPGlite) {
            dek = await readPGliteDEK(id);
        }

        return {
            machine: {
                id: machine.id,
                metadata: machine.metadata,
                metadataVersion: machine.metadataVersion,
                daemonState: machine.daemonState,
                daemonStateVersion: machine.daemonStateVersion,
                dataEncryptionKey: dek,
                seq: machine.seq,
                active: machine.active,
                activeAt: machine.lastActiveAt.getTime(),
                createdAt: machine.createdAt.getTime(),
                updatedAt: machine.updatedAt.getTime()
            }
        };
    });

}