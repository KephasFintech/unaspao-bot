import crypto from 'node:crypto';
import { loadConfig } from '../../lib/config.js';
import { createEvolutionClient, parseEvolutionWebhook } from '../../lib/evolutionClient.js';
import { createUnaspaoClient } from '../../lib/unaspaoClient.js';
import { createSessionStore } from '../../lib/sessionStore.js';
import { resolveTenantConfig } from '../../lib/tenantResolver.js';
import { handleIncomingMessage } from '../../lib/botFlow.js';
import { handleWithGemini, handleWithGroq } from '../../lib/aiAgent.js';

function safeEqual(a, b) {
    const ba = Buffer.from(String(a || ''));
    const bb = Buffer.from(String(b || ''));
    return ba.length > 0 && ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

export default async function handler(req, res) {
    if (req.method === 'GET') {
        return res.status(200).json({ ok: true, service: 'unaspao-bot-webhook', mode: 'multi-tenant' });
    }
    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
    }

    const baseConfig = loadConfig();

    // Protect webhook URL with ?token=... or x-webhook-token header
    if (baseConfig.webhookToken) {
        const provided = req.query?.token || req.headers['x-webhook-token'] || '';
        if (!safeEqual(baseConfig.webhookToken, provided)) {
            return res.status(401).json({ error: 'Invalid webhook token' });
        }
    }

    const incoming = parseEvolutionWebhook(req.body, baseConfig.ignoreNumbers);
    if (!incoming) {
        return res.status(200).json({ ignored: true });
    }

    // Resolve which studio owns this Evolution API instance (from Super Admin /admin)
    const tenantConfig = await resolveTenantConfig(incoming.instance, baseConfig);
    if (!tenantConfig) {
        return res.status(200).json({ ignored: true, reason: 'instance_not_active', instance: incoming.instance });
    }

    const store = createSessionStore(tenantConfig.databaseUrl);
    const scopedStore = {
        get: (phone) => store.get(`${tenantConfig.evolution.instance}:${phone}`),
        set: (phone, state) => store.set(`${tenantConfig.evolution.instance}:${phone}`, state),
        clear: (phone) => store.clear(`${tenantConfig.evolution.instance}:${phone}`),
    };
    const unaspao = createUnaspaoClient(tenantConfig);
    const evolution = createEvolutionClient(tenantConfig);

    try {
        let result = null;
        let engine = 'menu';
        let fallbackReason = null;

        if (tenantConfig.groq.apiKey) {
            try {
                result = await handleWithGroq({
                    phone: incoming.phone,
                    pushName: incoming.pushName,
                    text: incoming.text,
                    config: tenantConfig,
                    unaspao,
                    store: scopedStore,
                });
                engine = 'groq';
            } catch (aiErr) {
                fallbackReason = `groq: ${aiErr.message}`;
                console.error('[groq-fallback]', tenantConfig.evolution.instance, aiErr.message);
            }
        }

        if (!result && tenantConfig.gemini.apiKey) {
            try {
                result = await handleWithGemini({
                    phone: incoming.phone,
                    pushName: incoming.pushName,
                    text: incoming.text,
                    config: tenantConfig,
                    unaspao,
                    store: scopedStore,
                });
                engine = 'gemini';
            } catch (aiErr) {
                fallbackReason = `gemini: ${aiErr.message}`;
                console.error('[gemini-fallback]', tenantConfig.evolution.instance, aiErr.message);
            }
        }

        if (!result) {
            result = await handleIncomingMessage({
                phone: incoming.phone,
                pushName: incoming.pushName,
                text: incoming.text,
                config: tenantConfig,
                unaspao,
                store: scopedStore,
            });
        }

        if (result.reply) {
            await evolution.sendText(incoming.phone, result.reply);
        }

        if (
            result.ownerNotification &&
            tenantConfig.studio.ownerWhatsapp &&
            tenantConfig.studio.ownerWhatsapp !== incoming.phone
        ) {
            await evolution.sendText(tenantConfig.studio.ownerWhatsapp, result.ownerNotification).catch((err) => {
                console.error('[owner-notify]', err.message);
            });
        }

        return res.status(200).json({
            ok: true,
            engine,
            ...(fallbackReason ? { fallbackReason } : {}),
            studio: tenantConfig.studio.name,
            instance: tenantConfig.evolution.instance,
            replied: Boolean(result.reply),
        });
    } catch (err) {
        console.error('[webhook-error]', tenantConfig.evolution.instance, err);
        await evolution
            .sendText(
                incoming.phone,
                `Ups, tuve un inconveniente momentáneo 😅. Intenta de nuevo en unos segundos o escribe *4* para hablar con *${tenantConfig.studio.ownerName}*.`
            )
            .catch(() => {});
        return res.status(200).json({ ok: false, error: err.message });
    } finally {
        await store.close().catch(() => {});
    }
}
