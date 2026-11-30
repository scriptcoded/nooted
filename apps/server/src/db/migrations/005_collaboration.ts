import { sql } from 'kysely'
import type { Kysely } from 'kysely'

// Comment threads, agent-uploaded attachments, a preview link, human approval, and an activity clock.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE feedback_items ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0`.execute(db)
  await sql`UPDATE feedback_items SET updated_at = created_at`.execute(db)
  await sql`ALTER TABLE feedback_items ADD COLUMN preview_url TEXT`.execute(db)
  await sql`ALTER TABLE feedback_items ADD COLUMN approved_by TEXT`.execute(db)
  await sql`ALTER TABLE feedback_items ADD COLUMN approved_at INTEGER`.execute(db)
  await db.schema
    .createIndex('feedback_items_project_updated_idx')
    .on('feedback_items')
    .columns(['project_id', 'updated_at', 'id'])
    .execute()

  await db.schema
    .createTable('feedback_comments')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('item_id', 'text', (c) => c.notNull().references('feedback_items.id').onDelete('cascade'))
    .addColumn('author_kind', 'text', (c) => c.notNull())
    .addColumn('author_user_id', 'text', (c) => c.notNull())
    .addColumn('author_label', 'text', (c) => c.notNull())
    .addColumn('body', 'text', (c) => c.notNull())
    .addColumn('created_at', 'integer', (c) => c.notNull())
    .execute()
  await db.schema
    .createIndex('feedback_comments_item_idx')
    .on('feedback_comments')
    .columns(['item_id', 'created_at', 'id'])
    .execute()

  await db.schema
    .createTable('comment_attachments')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('item_id', 'text', (c) => c.notNull().references('feedback_items.id').onDelete('cascade'))
    .addColumn('grant_id', 'text', (c) => c.notNull())
    .addColumn('comment_id', 'text', (c) => c.references('feedback_comments.id').onDelete('cascade'))
    .addColumn('blob_key', 'text', (c) => c.notNull())
    .addColumn('content_type', 'text', (c) => c.notNull())
    .addColumn('size', 'integer', (c) => c.notNull())
    .addColumn('created_at', 'integer', (c) => c.notNull())
    .execute()
  await db.schema.createIndex('comment_attachments_item_idx').on('comment_attachments').columns(['item_id']).execute()
  await db.schema.createIndex('comment_attachments_comment_idx').on('comment_attachments').columns(['comment_id']).execute()
}
