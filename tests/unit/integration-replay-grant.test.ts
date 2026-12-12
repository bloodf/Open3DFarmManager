import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { IntegrationJobsService } from '../../apps/farm/server/services/integration-jobs.ts'
import { IntegrationActionsService } from '../../apps/farm/server/services/integration-actions.ts'
import {
  IntegrationDeliveryService,
  type EnvelopeRecord,
  type IntegrationDeliveryStore,
  type EnvelopeInbox,
} from '../../apps/farm/server/services/integration-delivery.ts'
import { IntegrationAuditService } from '../../apps/farm/server/services/integration-audit.ts'
import {
  decodeApiEnvelopeFrame,
  verifyApiEnvelope,
} from '../../packages/farm-protocol/src/api-envelope.ts'
import type { IntegrationGrant } from '../../apps/farm/server/services/integration-apps.ts'
import type { IntegrationPrincipal } from '../../apps/farm/server/utils/integration-auth.ts'

const farmId = '11111111-1111-4111-8111-111111111111'
const printerId = '22222222-2222-4222-8222-222222222222'
const appId = '33333333-3333-4333-8333-333333333333'
const versionId = '44444444-4444-4444-8444-444444444444'
const grant = (
  id: string,
  scopes: IntegrationGrant['scopes'],
  requiresApproval: boolean,
): IntegrationGrant => ({
  id,
  appId,
  farmId,
  printerAssignmentId: printerId,
  scopes,
  requiresApproval,
  createdAt: 1,
  disabledAt: null,
  disabledReason: null,
})

describe('integration replay grant and actions', () => {
  it('holds a library replay when the combined grant requires approval', async () => {
    const startGrant = grant('start-grant', ['jobs:start'], false)
    const writeGrant = grant('write-grant', ['jobs:start', 'jobs:write'], true)
    const created: { grantId: string; status: string }[] = []
    const issued: { grantId: string }[] = []
    const service = new IntegrationJobsService({
      store: {
        target: async () => ({ farmId, agentId: 'agent' }),
        create: async (job) => {
          created.push({ grantId: job.grantId, status: job.status })
          return {
            kind: 'created',
            record: { ...job, createdAt: 1, updatedAt: 1 },
          }
        },
        get: async () => null,
      },
      library: {
        version: async () => ({
          id: versionId,
          farmId,
          sha256: 'ab'.repeat(32),
          sizeBytes: 12,
          displayName: 'part.gcode',
          plateCount: 1,
          storageMode: 'connector',
        }),
        recordReplay: async () => undefined,
      },
      envelopes: {
        issue: async (input) => {
          issued.push({ grantId: input.grantId })
          throw new Error('held replay must not issue an envelope')
        },
        deliver: async () => 'sent',
        get: async () => null,
      },
    })
    const principal: IntegrationPrincipal = {
      appId,
      scopes: ['jobs:start', 'jobs:write'],
      grants: [startGrant, writeGrant],
    }

    const result = await service.submit(principal, printerId, 'replay-1', {
      libraryVersionId: versionId,
      bedEmptyConfirmed: true,
    })

    expect(result).toMatchObject({ ok: true, job: { status: 'held' } })
    expect(created).toEqual([{ grantId: 'write-grant', status: 'held' }])
    expect(issued).toEqual([])
  })

  it('refuses start_library_print on the integration actions endpoint', async () => {
    const create = vi.fn()
    const service = new IntegrationActionsService({
      store: {
        target: async () => ({
          farmId,
          agentId: 'agent',
          controls: ['start_library_print'],
        }),
        existing: async () => null,
        create,
        get: async () => null,
      },
      envelopes: {
        issue: async () => {
          throw new Error(
            'start_library_print must not issue an action envelope',
          )
        },
        deliver: async () => 'sent',
        get: async () => null,
      },
    })
    const principal: IntegrationPrincipal = {
      appId,
      scopes: ['control:extended'],
      grants: [grant('control-grant', ['control:extended'], false)],
    }

    const result = await service.submit(principal, printerId, 'action-1', {
      action: 'start_library_print',
      args: { sha256: 'ab'.repeat(32) },
    })

    expect(result).toEqual({ ok: false, problem: 'unsupported' })
    expect(create).not.toHaveBeenCalled()
  })
})

it.each(['sent', 'revoked'] as const)(
  'binds signed replay authority to every fresh claim (%s)',
  async (outcome) => {
    const keys = await crypto.subtle.generateKey('Ed25519', false, [
      'sign',
      'verify',
    ])
    const now = Date.now()
    let record: EnvelopeRecord | null = null
    const store: IntegrationDeliveryStore = {
      insert: async (input) => {
        record = {
          ...input,
          status: 'pending',
          refusalCode: null,
          resultDetail: null,
          historyEntryId: null,
          createdAt: now,
          updatedAt: now,
        }
        return { kind: 'created', record }
      },
      get: async () => record,
      listPending: async () => (record ? [record] : []),
      claim: vi.fn<IntegrationDeliveryStore['claim']>(async () =>
        record ? { ...record, status: 'sending' } : null,
      ),
      settleUnclaimable: vi.fn<IntegrationDeliveryStore['settleUnclaimable']>(
        async () => (record ? { ...record, status: 'rejected' } : null),
      ),
      transition: async (_id, _from, status) => {
        if (!record) return null
        record = { ...record, status }
        return record
      },
      sweep: async () => [],
    }
    const sendToAgentInbox = vi
      .fn<EnvelopeInbox['sendToAgentInbox']>()
      .mockReturnValueOnce('no-inbox')
      .mockReturnValue('sent')
    const agentId = randomUUID()
    const service = new IntegrationDeliveryService({
      store,
      inbox: { sendToAgentInbox },
      audit: new IntegrationAuditService({
        append: async (input) => ({ ...input, id: randomUUID() }),
        listForOwner: async () => [],
      }),
      signer: { kid: 'test', signingKey: keys.privateKey },
      now: () => now,
    })
    const issued = await service.issue({
      appId,
      grantId: randomUUID(),
      farmId,
      agentId,
      printerAssignmentId: printerId,
      resourceId: randomUUID(),
      ttlMs: 60000,
      command: {
        kind: 'action',
        action: {
          action: 'start_library_print',
          args: {
            sha256: 'ab'.repeat(32),
            versionId,
            filename: 'part.pm7m',
            profile: 'anycubic:photon-mono-m7',
            plate: 1,
          },
        },
      },
    })
    expect(issued.ok).toBe(true)
    if (!issued.ok) throw new Error('expected signed replay')
    const { envelope } = decodeApiEnvelopeFrame(issued.record.wire)
    expect(envelope.grant_proof).toEqual({
      v: 1,
      scopes: ['jobs:write', 'jobs:start'],
    })
    expect(
      (
        await verifyApiEnvelope(envelope, keys.publicKey, {
          farmId,
          agentId,
          now,
        })
      ).ok,
    ).toBe(true)
    expect(await service.deliver(issued.record.cmdId)).toBe('no-inbox')
    if (outcome === 'revoked')
      vi.mocked(store.claim).mockResolvedValueOnce(null)
    expect(await service.deliver(issued.record.cmdId)).toBe(
      outcome === 'revoked' ? 'rejected' : 'sent',
    )
    expect(store.claim).toHaveBeenCalledTimes(2)
    for (const call of sendToAgentInbox.mock.calls) {
      expect(call).toEqual([
        farmId,
        agentId,
        issued.record.wire,
        {
          scope: 'jobs:write',
          confirmedAt: now,
          grantConfirmation: {
            v: 1,
            scopes: ['jobs:write', 'jobs:start'],
            app_id: appId,
            grant_id: issued.record.grantId,
            farm_id: farmId,
            agent_id: agentId,
            assignment_id: printerId,
            cmd_id: issued.record.cmdId,
            nonce: issued.record.nonce,
            grant_epoch: now,
          },
        },
      ])
    }
    // A refused fresh claim cannot produce a second authority confirmation.
    expect(sendToAgentInbox).toHaveBeenCalledTimes(
      outcome === 'revoked' ? 1 : 2,
    )
  },
)
