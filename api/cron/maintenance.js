import crypto from 'node:crypto';
import { loadConfig } from '../../lib/config.js';
import { createUnaspaoClient } from '../../lib/unaspaoClient.js';
import { createEvolutionClient } from '../../lib/evolutionClient.js';
import { listActiveTenants } from '../../lib/tenantResolver.js';

function safeEqual(a, b) {
    const ba = Buffer.from(String(a || ''));
    const bb = Buffer.from(String(b || ''));
    return ba.length > 0 && ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/**
 * Daily Vercel Cron (14:00 UTC = 10:00 AM Venezuela).
 * Iterates over ALL active multi-tenant studios configured in Super Admin (/admin),
 * sends 21-day maintenance reminders via each studio's Evolution instance, and marks them reminded.
 */
export default async function handler(req, res) {
    const baseConfig = loadConfig();

    if (baseConfig.cronSecret) {
        const auth = String(req.headers.authorization || '');
        const bearer = auth.startsWith('Bearer ') ? auth.slice(7) : '';
        const querySecret = String(req.query?.secret || '');
        if (!safeEqual(baseConfig.cronSecret, bearer) && !safeEqual(baseConfig.cronSecret, querySecret)) {
            return res.status(401).json({ error: 'Unauthorized cron call' });
        }
    }

    try {
        const tenants = await listActiveTenants(baseConfig);
        const summary = [];

        for (const tenant of tenants) {
            const unaspao = createUnaspaoClient(tenant);
            const evolution = createEvolutionClient(tenant);
            const { due = [] } = await unaspao.getMaintenanceDue();

            let sent = 0;
            const failed = [];

            for (const item of due) {
                const name = item.client_name ? ` *${item.client_name}*` : '';
                const message = [
                    `¡Hola${name}! ✨`,
                    '',
                    `Te escribimos de *${tenant.studio.name}* by ${tenant.studio.ownerName} 💅`,
                    `Ya se cumplen *${tenant.studio.maintenanceDays} días* desde tu último servicio (*${item.service_name}*) y es el momento ideal para tu mantenimiento y cuidar tu uña natural.`,
                    '',
                    'Responde *2* por aquí si deseas ver los horarios disponibles y agendar tu cita 💖',
                ].join('\n');

                try {
                    await evolution.sendText(item.client_phone, message);
                    await unaspao.markMaintenanceReminded(item.ulid);
                    sent += 1;
                } catch (err) {
                    console.error('[maintenance-remind]', tenant.evolution.instance, item.ulid, err.message);
                    failed.push({ ulid: item.ulid, error: err.message });
                }
            }

            summary.push({
                studio: tenant.studio.name,
                instance: tenant.evolution.instance,
                checked: due.length,
                sent,
                failed,
            });
        }

        return res.status(200).json({ ok: true, studios: summary.length, summary });
    } catch (err) {
        console.error('[cron-maintenance]', err);
        return res.status(500).json({ ok: false, error: err.message });
    }
}
