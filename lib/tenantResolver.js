/**
 * Multi-tenant studio resolver for Evolution API instances.
 * Looks up each studio's live bot configuration managed from Uñaspao Super Admin (/admin).
 * Falls back to single-studio env vars (STUDIO_ULID + EVOLUTION_INSTANCE) if configured.
 */
const CACHE_TTL_MS = 60 * 1000;
const tenantCache = new Map();

function buildTenantConfig(baseConfig, raw) {
    return {
        ...baseConfig,
        unaspao: {
            ...baseConfig.unaspao,
            studioUlid: raw.studio_ulid,
        },
        evolution: {
            ...baseConfig.evolution,
            instance: raw.evolution_instance,
        },
        studio: {
            name: raw.studio_name || baseConfig.studio.name,
            ownerName: raw.owner_name || baseConfig.studio.ownerName,
            ownerWhatsapp: String(raw.owner_whatsapp || '').replace(/\D/g, ''),
            address: raw.address || baseConfig.studio.address,
            instagram: raw.instagram || baseConfig.studio.instagram,
            maintenanceDays: Number(raw.maintenance_days || baseConfig.studio.maintenanceDays || 21),
        },
        schedule: {
            ...baseConfig.schedule,
            utcOffset: raw.schedule?.utc_offset || baseConfig.schedule.utcOffset,
            openHour: Number.isInteger(raw.schedule?.open_hour) ? raw.schedule.open_hour : baseConfig.schedule.openHour,
            closeHour: Number.isInteger(raw.schedule?.close_hour) ? raw.schedule.close_hour : baseConfig.schedule.closeHour,
            workDays: Array.isArray(raw.schedule?.work_days) && raw.schedule.work_days.length
                ? raw.schedule.work_days
                : baseConfig.schedule.workDays,
        },
    };
}

export async function resolveTenantConfig(instanceName, baseConfig, fetchImpl = globalThis.fetch) {
    const instance = String(instanceName || baseConfig.evolution.instance || '').trim();
    if (!instance) return null;

    const cached = tenantCache.get(instance);
    if (cached && Date.now() < cached.expiresAt) {
        return cached.value;
    }

    const { apiUrl, token } = baseConfig.unaspao;
    if (apiUrl && token) {
        try {
            const res = await fetchImpl(
                `${apiUrl}/api/v1/integrations/bots/by-instance/${encodeURIComponent(instance)}`,
                { headers: { Accept: 'application/json', Authorization: `Bearer ${token}` } }
            );
            if (res.ok) {
                const raw = await res.json();
                const cfg = buildTenantConfig(baseConfig, raw);
                tenantCache.set(instance, { value: cfg, expiresAt: Date.now() + CACHE_TTL_MS });
                return cfg;
            }
        } catch (err) {
            console.error('[tenant-resolver]', err.message);
        }
    }

    // Fallback to single-tenant env configuration (if STUDIO_ULID is explicitly set)
    if (baseConfig.unaspao.studioUlid && (!baseConfig.evolution.instance || baseConfig.evolution.instance === instance)) {
        return {
            ...baseConfig,
            evolution: { ...baseConfig.evolution, instance },
        };
    }

    return null;
}

export async function listActiveTenants(baseConfig, fetchImpl = globalThis.fetch) {
    const { apiUrl, token } = baseConfig.unaspao;
    if (apiUrl && token) {
        try {
            const res = await fetchImpl(`${apiUrl}/api/v1/integrations/bots/active`, {
                headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
            });
            if (res.ok) {
                const json = await res.json();
                const tenants = (json.tenants || []).map((raw) => buildTenantConfig(baseConfig, raw));
                if (tenants.length > 0) return tenants;
            }
        } catch (err) {
            console.error('[active-tenants]', err.message);
        }
    }

    // Fallback to single-studio env config
    if (baseConfig.unaspao.studioUlid && baseConfig.evolution.instance) {
        return [baseConfig];
    }

    return [];
}

export function clearTenantCache() {
    tenantCache.clear();
}
