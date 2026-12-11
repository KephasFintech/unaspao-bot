import crypto from 'node:crypto';
import { loadConfig } from '../../lib/config.js';
import { createEvolutionClient, parseEvolutionWebhook } from '../../lib/evolutionClient.js';
import { createUnaspaoClient } from '../../lib/unaspaoClient.js';
import { createSessionStore } from '../../lib/sessionStore.js';
import { handleIncomingMessage } from '../../lib/botFlow.js';

function safeEqual(a, b) {
    const ba = Buffer.from(String(a || ''));
    const bb = Buffer.from(String(b || ''));
    return ba.length > 0 && ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

export default async function handler(req, res) {
    if (req.method === 'GET') {
        return res.status(200).json({ ok: true, service: 'unaspao-bot-webhook' });
    }
    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
    }

    const config = loadConfig();

    // Protect webhook URL with ?token=... or x-webhook-token header
    if (config.webhookToken) {
        const provided = req.query?.token || req.headers['x-webhook-token'] || '';
        if (!safeEqual(config.webhookToken, provided)) {
            return res.status(401).json({ error: 'Invalid webhook token' });
        }
    }

    const incoming = parseEvolutionWebhook(req.body, config.ignoreNumbers);
    if (!incoming) {
        return res.status(200).json({ ignored: true });
    }

    const store = createSessionStore(config.databaseUrl);
    const unaspao = createUnaspaoClient(config);
    const evolution = createEvolutionClient(config);

    try {
        const result = await handleIncomingMessage({
            phone: incoming.phone,
            pushName: incoming.pushName,
            text: incoming.text,
            config,
            unaspao,
            store,
        });

        if (result.reply) {
            await evolution.sendText(incoming.phone, result.reply);
        }

        if (result.ownerNotification && config.studio.ownerWhatsapp && config.studio.ownerWhatsapp !== incoming.phone) {
            await evolution.sendText(config.studio.ownerWhatsapp, result.ownerNotification).catch((err) => {
                console.error('[owner-notify]', err.message);
            });
        }

        return res.status(200).json({ ok: true, replied: Boolean(result.reply) });
    } catch (err) {
        console.error('[webhook-error]', err);
        await evolution
            .sendText(
                incoming.phone,
                `Ups, tuve un inconveniente momentáneo 😅. Intenta de nuevo en unos segundos o escribe *4* para hablar con *${config.studio.ownerName}*.`
            )
            .catch(() => {});
        return res.status(200).json({ ok: false, error: err.message });
    } finally {
        await store.close().catch(() => {});
    }
}
