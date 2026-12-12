/** Centralized, validated configuration read from environment variables. */
const list = (value, fallback = '') =>
    String(value ?? fallback)
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean);

const int = (value, fallback) => {
    const n = Number.parseInt(String(value ?? ''), 10);
    return Number.isFinite(n) ? n : fallback;
};

export function loadConfig(env = process.env) {
    return {
        unaspao: {
            apiUrl: String(env.UNASPAO_API_URL || 'https://paola-car3.onrender.com').replace(/\/+$/, ''),
            studioUlid: env.STUDIO_ULID || '',
            token: env.ADMIN_API_TOKEN || '',
        },
        evolution: {
            apiUrl: String(env.EVOLUTION_API_URL || '').replace(/\/+$/, ''),
            instance: env.EVOLUTION_INSTANCE || '',
            apiKey: env.EVOLUTION_API_KEY || '',
            version: int(env.EVOLUTION_API_VERSION, 2),
        },
        webhookToken: env.WEBHOOK_TOKEN || '',
        cronSecret: env.CRON_SECRET || '',
        databaseUrl: env.DATABASE_URL || '',
        gemini: {
            apiKey: String(env.GEMINI_API_KEY || '').trim(),
            model: String(env.GEMINI_MODEL || 'gemini-flash-lite-latest').trim(),
        },
        groq: {
            apiKey: String(env.GROQ_API_KEY || '').trim(),
            model: String(env.GROQ_MODEL || 'llama-3.3-70b-versatile').trim(),
        },
        studio: {
            name: env.STUDIO_NAME || 'Uñaspao',
            ownerName: env.OWNER_NAME || 'Paola',
            ownerWhatsapp: String(env.OWNER_WHATSAPP || '').replace(/\D/g, ''),
            address: env.STUDIO_ADDRESS || 'Escríbenos y te enviamos la ubicación exacta 📍',
            instagram: env.STUDIO_INSTAGRAM || 'https://www.instagram.com/unaspao13/',
            maintenanceDays: int(env.MAINTENANCE_DAYS, 21),
        },
        schedule: {
            utcOffset: env.UTC_OFFSET || '-04:00',
            workDays: list(env.WORK_DAYS, '1,2,3,4,5,6').map(Number),
            openHour: int(env.OPEN_HOUR, 9),
            closeHour: int(env.CLOSE_HOUR, 18),
            stepMinutes: Math.max(15, int(env.SLOT_STEP_MINUTES, 60)),
            daysAhead: Math.min(10, Math.max(1, int(env.DAYS_AHEAD, 6))),
            minNoticeMinutes: int(env.MIN_NOTICE_MINUTES, 60),
        },
        ignoreNumbers: list(env.IGNORE_NUMBERS).map((n) => n.replace(/\D/g, '')),
    };
}
