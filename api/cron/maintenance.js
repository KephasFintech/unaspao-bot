import crypto from 'node:crypto';
import { loadConfig } from '../../lib/config.js';
import { createUnaspaoClient } from '../../lib/unaspaoClient.js';
import { createEvolutionClient } from '../../lib/evolutionClient.js';

function safeEqual(a, b) {
    const ba = Buffer.from(String(a || ''));
    const bb = Buffer.from(String(b || ''));
    return ba.length > 0 && ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/**
 * Daily Vercel Cron (14:00 UTC = 10:00 AM Venezuela).
 * Queries Render for clients whose 21-day maintenance is due, sends each a warm
 * WhatsApp message via Evolution API, and marks them reminded in Render.
 */
export default async function handler(req, res) {
    const config = loadConfig();

    if (config.cronSecret) {
        const auth = String(req.headers.authorization || '');
        const bearer = auth.startsWith('Bearer ') ? auth.slice(7) : '';
        const querySecret = String(req.query?.secret || '');
        if (!safeEqual(config.cronSecret, bearer) && !safeEqual(config.cronSecret, querySecret)) {
            return res.status(401).json({ error: 'Unauthorized cron call' });
        }
    }

    const unaspao = createUnaspaoClient(config);
    const evolution = createEvolutionClient(config);

    try {
        const { due = [] } = await unaspao.getMaintenanceDue();
        const sent = [];
        const failed = [];

        for (const item of due) {
            const name = item.client_name ? ` *${item.client_name}*` : '';
            const message = [
                `¡Hola${name}! ✨`,
                '',
                `Te escribimos de *${config.studio.name}* by ${config.studio.ownerName} 💅`,
                `Ya se cumplen *${config.studio.maintenanceDays} días* desde tu último servicio (*${item.service_name}*) y es el momento ideal para tu mantenimiento y cuidar tu uña natural.`,
                '',
                'Responde *2* por aquí si deseas ver los horarios disponibles y agendar tu cita 💖',
            ].join('\n');

            try {
                await evolution.sendText(item.client_phone, message);
                await unaspao.markMaintenanceReminded(item.ulid);
                sent.push(item.ulid);
            } catch (err) {
                console.error('[maintenance-remind]', item.ulid, err.message);
                failed.push({ ulid: item.ulid, error: err.message });
            }
        }

        return res.status(200).json({ ok: true, checked: due.length, sent: sent.length, failed });
    } catch (err) {
        console.error('[cron-maintenance]', err);
        return res.status(500).json({ ok: false, error: err.message });
    }
}
