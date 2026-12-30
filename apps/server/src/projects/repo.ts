import { randomBytes, randomUUID } from 'node:crypto'
import { DEFAULT_AGENT_MODELS, DEFAULT_GO_MODELS, DEFAULT_PROVIDER } from '@nooted/shared/agent-settings'
import type { AgentModel, AgentModels, AgentProvider, GoModel, GoModels } from '@nooted/shared/agent-settings'
import type { Kysely } from 'kysely'
import type { AuthUser } from '../auth/middleware.ts'
import type { BlobStore } from '../blobs.ts'
import type { DB } from '../db/schema.ts'

export const DEFAULT_RETENTION_DAYS = 90

/** What anyone who can see a project gets. */
export type ProjectRef = { id: string; name: string }
export type ProjectSummary = ProjectRef & { publicKey: string; retentionDays: number | null } & AgentChoice
/** What an admin chooses about a project's agent. */
export type AgentChoice = AgentModels & GoModels & { provider: AgentProvider }

const toRef = (row: ProjectRef): ProjectRef => ({ id: row.id, name: row.name })

type ProjectRow = { id: string; name: string; public_key: string; retention_days: number | null; triage_model: string; work_model: string; provider: string; go_triage_model: string; go_work_model: string }

type ChoiceRow = Pick<ProjectRow, 'triage_model' | 'work_model' | 'provider' | 'go_triage_model' | 'go_work_model'>

const toChoice = (row: ChoiceRow): AgentChoice => ({
  provider: row.provider as AgentProvider,
  triageModel: row.triage_model as AgentModel,
  workModel: row.work_model as AgentModel,
  goTriageModel: row.go_triage_model as GoModel,
  goWorkModel: row.go_work_model as GoModel,
})

const toSummary = (row: ProjectRow): ProjectSummary => ({
  id: row.id,
  name: row.name,
  publicKey: row.public_key,
  retentionDays: row.retention_days,
  ...toChoice(row),
})

export function createProjectRepo(db: Kysely<DB>, blobs: BlobStore) {
  const visible = (user: AuthUser) => {
    const q = db.selectFrom('projects').selectAll('projects')
    return user.isAdmin
      ? q
      : q.where('projects.id', 'in', db.selectFrom('project_members').select('project_id').where('user_id', '=', user.id))
  }

  return {
    async create(name: string): Promise<ProjectSummary> {
      const row = {
        id: randomUUID(),
        name,
        public_key: `pk_${randomBytes(16).toString('base64url')}`,
        retention_days: DEFAULT_RETENTION_DAYS,
        created_at: Date.now(),
      }
      await db.insertInto('projects').values(row).execute()
      return toSummary({
        ...row,
        provider: DEFAULT_PROVIDER,
        triage_model: DEFAULT_AGENT_MODELS.triageModel,
        work_model: DEFAULT_AGENT_MODELS.workModel,
        go_triage_model: DEFAULT_GO_MODELS.goTriageModel,
        go_work_model: DEFAULT_GO_MODELS.goWorkModel,
      })
    },

    /** Settings are for admins: a member gets id and name. */
    async list(user: AuthUser): Promise<(ProjectSummary | ProjectRef)[]> {
      const rows = await visible(user).orderBy('projects.created_at').orderBy('projects.id').execute()
      return rows.map(user.isAdmin ? toSummary : toRef)
    },

    async get(user: AuthUser, id: string) {
      const row = await visible(user).where('projects.id', '=', id).executeTakeFirst()
      if (!row) return null
      if (!user.isAdmin) return { ...toRef(row), canManage: false as const }
      const origins = await db
        .selectFrom('project_origins')
        .select('origin')
        .where('project_id', '=', id)
        .orderBy('origin')
        .execute()
      const members = await db
        .selectFrom('project_members')
        .leftJoin('users', 'users.id', 'project_members.user_id')
        .select(['project_members.email_lower', 'project_members.user_id', 'users.name'])
        .where('project_members.project_id', '=', id)
        .orderBy('project_members.email_lower')
        .execute()
      return {
        ...toSummary(row),
        origins: origins.map((o) => o.origin),
        members: members.map((m) => ({
          email: m.email_lower,
          userId: m.user_id,
          name: m.name,
          pending: m.user_id === null,
        })),
        canManage: true as const,
      }
    },

    async agentChoice(id: string): Promise<AgentChoice> {
      const row = await db
        .selectFrom('projects')
        .select(['triage_model', 'work_model', 'provider', 'go_triage_model', 'go_work_model'])
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
      return toChoice(row)
    },

    async update(id: string, patch: { name?: string; retentionDays?: number | null } & Partial<AgentChoice>) {
      const set: { name?: string; retention_days?: number | null; triage_model?: AgentModel; work_model?: AgentModel; provider?: AgentProvider; go_triage_model?: GoModel; go_work_model?: GoModel } = {}
      if (patch.name !== undefined) set.name = patch.name
      if (patch.retentionDays !== undefined) set.retention_days = patch.retentionDays
      if (patch.triageModel !== undefined) set.triage_model = patch.triageModel
      if (patch.workModel !== undefined) set.work_model = patch.workModel
      if (patch.provider !== undefined) set.provider = patch.provider
      if (patch.goTriageModel !== undefined) set.go_triage_model = patch.goTriageModel
      if (patch.goWorkModel !== undefined) set.go_work_model = patch.goWorkModel
      if (Object.keys(set).length > 0) await db.updateTable('projects').set(set).where('id', '=', id).execute()
    },

    async remove(id: string) {
      // FK cascades remove origins, members, tokens and items.
      const items = await db.selectFrom('feedback_items').select('id').where('project_id', '=', id).execute()
      await db.deleteFrom('projects').where('id', '=', id).execute()
      await blobs.deletePrefix(`projects/${id}/`)
      for (const item of items) await blobs.deletePrefix(`attachments/${item.id}/`)
    },

    async addOrigin(id: string, origin: string) {
      await db.insertInto('project_origins').values({ project_id: id, origin }).onConflict((oc) => oc.doNothing()).execute()
    },

    async removeOrigin(id: string, origin: string) {
      await db.deleteFrom('project_origins').where('project_id', '=', id).where('origin', '=', origin).execute()
    },

    async addMember(id: string, email: string) {
      const user = await db
        .selectFrom('users')
        .select('id')
        .where((eb) => eb(eb.fn('lower', ['email']), '=', email))
        .where('email_verified', '=', 1)
        .executeTakeFirst()
      await db
        .insertInto('project_members')
        .values({ project_id: id, email_lower: email, user_id: user?.id ?? null })
        .onConflict((oc) => oc.doNothing())
        .execute()
    },

    async removeMember(id: string, email: string) {
      await db.transaction().execute(async (trx) => {
        const member = await trx
          .selectFrom('project_members')
          .select('user_id')
          .where('project_id', '=', id)
          .where('email_lower', '=', email)
          .executeTakeFirst()
        if (!member) return
        await trx.deleteFrom('project_members').where('project_id', '=', id).where('email_lower', '=', email).execute()
        if (member.user_id) {
          await trx
            .updateTable('upload_tokens')
            .set({ revoked_at: Date.now() })
            .where('project_id', '=', id)
            .where('user_id', '=', member.user_id)
            .where('revoked_at', 'is', null)
            .execute()
        }
      })
    },
  }
}

export type ProjectRepo = ReturnType<typeof createProjectRepo>
