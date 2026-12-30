import { Migrator } from 'kysely/migration'
import type { Kysely } from 'kysely'
import type { MigrationProvider } from 'kysely/migration'
import * as m001 from './migrations/001_init.ts'
import * as m002 from './migrations/002_capture_count.ts'
import * as m003 from './migrations/003_oauth.ts'
import * as m004 from './migrations/004_oauth_token_binding.ts'
import * as m005 from './migrations/005_collaboration.ts'
import * as m006 from './migrations/006_agent_activity.ts'
import * as m007 from './migrations/007_report_comments.ts'
import * as m008 from './migrations/008_preview_tokens.ts'
import * as m009 from './migrations/009_preview_status.ts'
import * as m010 from './migrations/010_status_events.ts'
import * as m011 from './migrations/011_comment_answers.ts'
import * as m012 from './migrations/012_usage_limits.ts'
import * as m013 from './migrations/013_deployments.ts'
import * as m014 from './migrations/014_pause_and_models.ts'
import * as m015 from './migrations/015_opencode_go.ts'
import * as m016 from './migrations/016_reply_fields.ts'

// Explicit list so ordering is visible and nothing is read from the filesystem.
const provider: MigrationProvider = {
  async getMigrations() {
    return { '001_init': m001, '002_capture_count': m002, '003_oauth': m003, '004_oauth_token_binding': m004, '005_collaboration': m005, '006_agent_activity': m006, '007_report_comments': m007, '008_preview_tokens': m008, '009_preview_status': m009, '010_status_events': m010, '011_comment_answers': m011, '012_usage_limits': m012, '013_deployments': m013, '014_pause_and_models': m014, '015_opencode_go': m015, '016_reply_fields': m016 }
  },
}

export async function migrateToLatest(db: Kysely<any>): Promise<void> {
  const migrator = new Migrator({ db, provider })
  const { error } = await migrator.migrateToLatest()
  if (error) throw error instanceof Error ? error : new Error(String(error))
}
