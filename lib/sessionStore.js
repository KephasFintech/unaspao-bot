import postgres from 'postgres';

const SESSION_TTL_MS = 30 * 60 * 1000; // 30 minutes of inactivity resets menu

/**
 * Conversation state store:
 *  - Uses PostgreSQL (Supabase) when DATABASE_URL is configured (required on Vercel serverless).
 *  - Falls back to in-memory Map for local simulator and automated tests.
 */
export function createSessionStore(databaseUrl = '') {
    if (!databaseUrl) {
        return createMemoryStore();
    }

    const sql = postgres(databaseUrl, {
        ssl: 'require',
        max: 1,
        idle_timeout: 20,
        prepare: false, // Required for Supabase Transaction Pooler (port 6543)
        onnotice: () => {},
    });

    let initialized = false;

    async function ensureTable() {
        if (initialized) return;
        await sql`
            CREATE TABLE IF NOT EXISTS bot_sessions (
                phone TEXT PRIMARY KEY,
                state JSONB NOT NULL,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
        `;
        initialized = true;
    }

    return {
        async get(phone) {
            await ensureTable();
            const rows = await sql`SELECT state, updated_at FROM bot_sessions WHERE phone = ${phone}`;
            if (!rows.length) return null;

            const state = rows[0].state;
            const updatedAt = new Date(rows[0].updated_at).getTime();

            // Keep human-handoff pause even past the 30-min menu TTL
            if (state?.pausedUntil && Date.now() < state.pausedUntil) {
                return state;
            }
            if (Date.now() - updatedAt > SESSION_TTL_MS) {
                return null;
            }
            return state;
        },

        async set(phone, state) {
            await ensureTable();
            await sql`
                INSERT INTO bot_sessions (phone, state, updated_at)
                VALUES (${phone}, ${sql.json(state)}, NOW())
                ON CONFLICT (phone)
                DO UPDATE SET state = EXCLUDED.state, updated_at = NOW()
            `;
        },

        async clear(phone) {
            await ensureTable();
            await sql`DELETE FROM bot_sessions WHERE phone = ${phone}`;
        },

        async close() {
            await sql.end({ timeout: 2 });
        },
    };
}

export function createMemoryStore() {
    const map = new Map();
    return {
        async get(phone) {
            const entry = map.get(phone);
            if (!entry) return null;
            if (entry.state?.pausedUntil && Date.now() < entry.state.pausedUntil) {
                return entry.state;
            }
            if (Date.now() - entry.updatedAt > SESSION_TTL_MS) {
                map.delete(phone);
                return null;
            }
            return entry.state;
        },
        async set(phone, state) {
            map.set(phone, { state, updatedAt: Date.now() });
        },
        async clear(phone) {
            map.delete(phone);
        },
        async close() {},
    };
}
