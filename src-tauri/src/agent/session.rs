use crate::agent::{AgentChatContext, AgentMessage};
use serde::{Deserialize, Serialize};
use sqlx::{sqlite::SqlitePoolOptions, Pool, Row, Sqlite};
use std::fs;
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PersistedAgentSession {
    pub session_id: String,
    pub title: String,
    pub history: Vec<AgentMessage>,
    pub context: AgentChatContext,
    pub summary: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentSessionListItem {
    pub session_id: String,
    pub title: String,
    pub updated_at: String,
    pub message_count: usize,
    pub notebook_path: Option<String>,
    pub server_id: Option<String>,
}

#[derive(Clone)]
pub struct AgentSessionStore {
    pool: Pool<Sqlite>,
}

impl AgentSessionStore {
    /// Close the connection pool, flushing pending SQLite writes.
    pub async fn close(&self) {
        self.pool.close().await;
    }

    pub async fn init() -> Result<Self, String> {
        let home_dir = std::env::var("HOME")
            .or_else(|_| std::env::var("USERPROFILE"))
            .unwrap_or_else(|_| ".".to_string());
        let config_dir = PathBuf::from(home_dir).join(".labnexus");
        fs::create_dir_all(&config_dir)
            .map_err(|error| format!("Failed to create LabNexus data directory: {}", error))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&config_dir, fs::Permissions::from_mode(0o700))
                .map_err(|error| format!("Failed to secure LabNexus data directory: {}", error))?;
        }
        let db_path = config_dir.join("data.db");
        let store = Self::init_at(db_path.clone()).await?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&db_path, fs::Permissions::from_mode(0o600))
                .map_err(|error| format!("Failed to secure Agent database: {}", error))?;
        }
        Ok(store)
    }

    pub(super) async fn init_at(db_path: PathBuf) -> Result<Self, String> {
        let db_url = format!("sqlite://{}?mode=rwc", db_path.to_string_lossy());
        let pool = SqlitePoolOptions::new()
            .max_connections(5)
            .connect(&db_url)
            .await
            .map_err(|error| format!("Failed to connect to Agent session database: {}", error))?;

        sqlx::query(
            "CREATE TABLE IF NOT EXISTS agent_sessions (
                session_id TEXT PRIMARY KEY,
                title TEXT NOT NULL DEFAULT 'New Chat',
                history_json TEXT NOT NULL,
                context_json TEXT NOT NULL,
                summary TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL
            );",
        )
        .execute(&pool)
        .await
        .map_err(|error| format!("Failed to initialize agent_sessions table: {}", error))?;

        for migration in [
            "ALTER TABLE agent_sessions ADD COLUMN title TEXT NOT NULL DEFAULT 'New Chat'",
            "ALTER TABLE agent_sessions ADD COLUMN summary TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE agent_sessions ADD COLUMN created_at TEXT NOT NULL DEFAULT ''",
        ] {
            let _ = sqlx::query(migration).execute(&pool).await;
        }

        // Keep the original notebook independent of the context sent with each turn.
        if !sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('agent_sessions') WHERE name = 'notebook_json')",
        )
        .fetch_one(&pool)
        .await
        .map_err(|error| error.to_string())?
        {
            sqlx::query("ALTER TABLE agent_sessions ADD COLUMN notebook_json TEXT")
                .execute(&pool)
                .await
                .map_err(|error| error.to_string())?;
        }

        Ok(Self { pool })
    }

    pub async fn load(&self, session_id: &str) -> Result<Option<PersistedAgentSession>, String> {
        let row = sqlx::query(
            "SELECT session_id, title, history_json, context_json, summary, created_at, updated_at
             FROM agent_sessions WHERE session_id = $1",
        )
        .bind(session_id)
        .fetch_optional(&self.pool)
        .await
        .map_err(|error| format!("Failed to load Agent session: {}", error))?;

        row.map(|row| {
            let history_json: String = row.get("history_json");
            let context_json: String = row.get("context_json");
            Ok(PersistedAgentSession {
                session_id: row.get("session_id"),
                title: row.get("title"),
                history: serde_json::from_str(&history_json)
                    .map_err(|error| format!("Invalid persisted Agent history: {}", error))?,
                context: serde_json::from_str(&context_json)
                    .map_err(|error| format!("Invalid persisted Agent context: {}", error))?,
                summary: row.get("summary"),
                created_at: row.get("created_at"),
                updated_at: row.get("updated_at"),
            })
        })
        .transpose()
    }

    pub async fn save(&self, session: &PersistedAgentSession) -> Result<(), String> {
        let history_json = serde_json::to_string(&session.history)
            .map_err(|error| format!("Failed to serialize Agent history: {}", error))?;
        let context_json = serde_json::to_string(&session.context)
            .map_err(|error| format!("Failed to serialize Agent context: {}", error))?;
        sqlx::query(
            "INSERT INTO agent_sessions (session_id, title, history_json, context_json, summary, created_at, updated_at, notebook_json)
             VALUES ($1, $2, $3, $4, $5, $6, $7,
                     json_object('notebook_path', json_extract($4, '$.notebook_path'), 'server_id', json_extract($4, '$.server_id')))
             ON CONFLICT(session_id) DO UPDATE SET
               title = excluded.title,
               history_json = excluded.history_json,
               notebook_json = COALESCE(agent_sessions.notebook_json,
                   json_object('notebook_path', json_extract(agent_sessions.context_json, '$.notebook_path'),
                               'server_id', json_extract(agent_sessions.context_json, '$.server_id'))),
               context_json = excluded.context_json,
               summary = excluded.summary,
               created_at = CASE
                 WHEN agent_sessions.created_at = '' THEN excluded.created_at
                 ELSE agent_sessions.created_at
               END,
               updated_at = excluded.updated_at",
        )
        .bind(&session.session_id)
        .bind(&session.title)
        .bind(history_json)
        .bind(context_json)
        .bind(&session.summary)
        .bind(&session.created_at)
        .bind(&session.updated_at)
        .execute(&self.pool)
        .await
        .map_err(|error| format!("Failed to save Agent session: {}", error))?;
        Ok(())
    }

    pub async fn update_history(
        &self,
        session_id: &str,
        history: &[AgentMessage],
        summary: &str,
    ) -> Result<(), String> {
        let history_json = serde_json::to_string(history).map_err(|err| err.to_string())?;
        let result = sqlx::query("UPDATE agent_sessions SET history_json = $1, summary = $2, updated_at = $3 WHERE session_id = $4")
            .bind(history_json).bind(summary).bind(chrono::Utc::now().to_rfc3339()).bind(session_id)
            .execute(&self.pool).await.map_err(|err| err.to_string())?;
        if result.rows_affected() == 0 {
            return Err("Conversation not found".into());
        }
        Ok(())
    }

    pub async fn delete(&self, session_id: &str) -> Result<(), String> {
        sqlx::query("DELETE FROM agent_sessions WHERE session_id = $1")
            .bind(session_id)
            .execute(&self.pool)
            .await
            .map_err(|error| format!("Failed to delete Agent session: {}", error))?;
        Ok(())
    }

    pub async fn list(&self) -> Result<Vec<AgentSessionListItem>, String> {
        // Legacy sessions use their last saved context until the next save.
        let rows = sqlx::query(
            "SELECT session_id, title, updated_at,
                    json_extract(COALESCE(notebook_json, context_json), '$.notebook_path') AS notebook_path,
                    json_extract(COALESCE(notebook_json, context_json), '$.server_id') AS server_id,
                    (SELECT COUNT(*) FROM json_each(history_json)
                     WHERE json_extract(value, '$.role') != 'system') AS message_count
             FROM agent_sessions ORDER BY updated_at DESC, rowid DESC",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(|error| format!("Failed to list Agent sessions: {}", error))?;
        Ok(rows
            .into_iter()
            .map(|row| AgentSessionListItem {
                session_id: row.get("session_id"),
                title: row.get("title"),
                updated_at: row.get("updated_at"),
                message_count: row.get::<i64, _>("message_count") as usize,
                notebook_path: row.get("notebook_path"),
                server_id: row.get("server_id"),
            })
            .collect())
    }

    pub async fn rename(&self, session_id: &str, title: &str) -> Result<(), String> {
        sqlx::query("UPDATE agent_sessions SET title = $1, updated_at = $2 WHERE session_id = $3")
            .bind(title)
            .bind(chrono::Utc::now().to_rfc3339())
            .bind(session_id)
            .execute(&self.pool)
            .await
            .map_err(|error| format!("Failed to rename Agent session: {}", error))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::{AgentSessionStore, PersistedAgentSession};
    use crate::agent::{AgentChatContext, AgentMessage};

    #[tokio::test]
    async fn persists_loads_and_deletes_session() {
        let path = std::env::temp_dir().join(format!(
            "labnexus-agent-session-{}.db",
            uuid::Uuid::new_v4()
        ));
        let store = AgentSessionStore::init_at(path.clone())
            .await
            .expect("initialize store");
        let session = PersistedAgentSession {
            session_id: "test-session".to_string(),
            title: "Test Session".to_string(),
            history: vec![AgentMessage::user("hello")],
            context: AgentChatContext {
                notebook_path: Some("a.ipynb".into()),
                server_id: Some("server".into()),
                ..Default::default()
            },
            summary: "summary".to_string(),
            created_at: chrono::Utc::now().to_rfc3339(),
            updated_at: chrono::Utc::now().to_rfc3339(),
        };
        store.save(&session).await.expect("save session");
        let loaded = store
            .load("test-session")
            .await
            .expect("load session")
            .expect("stored session");
        assert_eq!(loaded.history.len(), 1);
        assert_eq!(loaded.history[0].content, "hello");
        assert_eq!(loaded.title, "Test Session");
        let listed = store.list().await.expect("list sessions");
        assert_eq!(listed[0].message_count, 1);
        assert_eq!(listed[0].notebook_path.as_deref(), Some("a.ipynb"));
        // Simulate a pre-migration record followed by a turn with context disabled.
        sqlx::query("UPDATE agent_sessions SET notebook_json = NULL")
            .execute(&store.pool)
            .await
            .unwrap();
        assert_eq!(
            store.list().await.unwrap()[0].server_id.as_deref(),
            Some("server")
        );
        let mut next = session.clone();
        next.context = AgentChatContext::default();
        store.save(&next).await.unwrap();
        next.context.notebook_path = Some("b.ipynb".into());
        store.save(&next).await.unwrap();
        let listed = store.list().await.unwrap();
        assert_eq!(listed[0].notebook_path.as_deref(), Some("a.ipynb"));
        assert_eq!(listed[0].server_id.as_deref(), Some("server"));
        store
            .rename("test-session", "Renamed")
            .await
            .expect("rename session");
        assert_eq!(
            store.load("test-session").await.unwrap().unwrap().title,
            "Renamed"
        );
        store.delete("test-session").await.expect("delete session");
        assert!(store.load("test-session").await.expect("reload").is_none());
        drop(store);
        let _ = std::fs::remove_file(path);
    }
}
