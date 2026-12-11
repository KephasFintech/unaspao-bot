import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../lib/config.js';
import { createMemoryStore } from '../lib/sessionStore.js';
import { handleIncomingMessage } from '../lib/botFlow.js';
import { parseEvolutionWebhook } from '../lib/evolutionClient.js';
import { resolveTenantConfig, clearTenantCache } from '../lib/tenantResolver.js';
import { handleWithGemini } from '../lib/aiAgent.js';

function makeConfig() {
    return loadConfig({
        STUDIO_NAME: 'Uñaspao',
        OWNER_NAME: 'Paola',
        OWNER_WHATSAPP: '584120000000',
        UTC_OFFSET: '-04:00',
        WORK_DAYS: '1,2,3,4,5,6',
        OPEN_HOUR: '9',
        CLOSE_HOUR: '18',
        SLOT_STEP_MINUTES: '60',
        DAYS_AHEAD: '6',
    });
}

function makeMockUnaspao({ busy = [], conflictOnce = false } = {}) {
    const created = [];
    let conflicted = false;

    return {
        created,
        async getCatalog() {
            return {
                currency: { symbol: '$', decimal_places: 2 },
                services: [
                    { id: 'svc_acrylic', name: 'Set Acrílico', duration_minutes: 120, public_price: 30 },
                    { id: 'svc_semi', name: 'Semipermanente', duration_minutes: 60, public_price: 15 },
                ],
            };
        },
        async getBusySlots() {
            return { busy };
        },
        async createAppointment(payload) {
            if (conflictOnce && !conflicted) {
                conflicted = true;
                const err = new Error('Ese horario ya está ocupado.');
                err.status = 409;
                err.code = 'slot_taken';
                throw err;
            }
            created.push(payload);
            return { ulid: 'appt_1', status: 'pending', service_name: 'Set Acrílico' };
        },
    };
}

test('full booking flow skips busy slots, creates appointment in Render, and notifies Paola', async () => {
    const config = makeConfig();
    const store = createMemoryStore();
    // Monday 2030-03-04 08:00 local (-04:00) = 12:00 UTC
    const now = new Date('2030-03-04T12:00:00Z');
    // 09:00-11:00 local (13:00-15:00 UTC) is busy -> first free 2h slot must be 11:00 AM
    const unaspao = makeMockUnaspao({
        busy: [{ starts_at: '2030-03-04T13:00:00Z', ends_at: '2030-03-04T15:00:00Z' }],
    });

    const step1 = await handleIncomingMessage({ phone: '584121111111', pushName: 'Camila', text: 'Hola', config, unaspao, store, now });
    assert.match(step1.reply, /Bienvenida a \*Uñaspao\*/);

    const step2 = await handleIncomingMessage({ phone: '584121111111', pushName: 'Camila', text: '2', config, unaspao, store, now });
    assert.match(step2.reply, /Set Acrílico/);

    const step3 = await handleIncomingMessage({ phone: '584121111111', pushName: 'Camila', text: '1', config, unaspao, store, now });
    assert.match(step3.reply, /Hoy · Lunes 4 mar/);

    const step4 = await handleIncomingMessage({ phone: '584121111111', pushName: 'Camila', text: '1', config, unaspao, store, now });
    assert.doesNotMatch(step4.reply, /9:00 AM/);
    assert.doesNotMatch(step4.reply, /10:00 AM/);
    assert.match(step4.reply, /11:00 AM/);

    const step5 = await handleIncomingMessage({ phone: '584121111111', pushName: 'Camila', text: '1', config, unaspao, store, now });
    assert.match(step5.reply, /Resumen de tu cita/);
    assert.match(step5.reply, /11:00 AM/);

    const step6 = await handleIncomingMessage({ phone: '584121111111', pushName: 'Camila', text: '1', config, unaspao, store, now });
    assert.match(step6.reply, /Cita registrada con éxito, Camila/);
    assert.match(step6.ownerNotification, /Nueva cita agendada por el Bot/);
    assert.equal(unaspao.created.length, 1);
    assert.equal(unaspao.created[0].scheduledAt, '2030-03-04T11:00:00-04:00');
    assert.equal(unaspao.created[0].serviceUlid, 'svc_acrylic');
});

test('handles 409 slot_taken race condition gracefully by re-listing free slots', async () => {
    const config = makeConfig();
    const store = createMemoryStore();
    const now = new Date('2030-03-04T12:00:00Z');
    const unaspao = makeMockUnaspao({ conflictOnce: true });

    await handleIncomingMessage({ phone: '584122222222', pushName: 'Sofía', text: '2', config, unaspao, store, now });
    await handleIncomingMessage({ phone: '584122222222', pushName: 'Sofía', text: '1', config, unaspao, store, now });
    await handleIncomingMessage({ phone: '584122222222', pushName: 'Sofía', text: '1', config, unaspao, store, now });
    await handleIncomingMessage({ phone: '584122222222', pushName: 'Sofía', text: '1', config, unaspao, store, now });

    const retry = await handleIncomingMessage({ phone: '584122222222', pushName: 'Sofía', text: '1', config, unaspao, store, now });
    assert.match(retry.reply, /acaba de ocuparse/);
    assert.equal(unaspao.created.length, 0);
});

test('human handoff pauses bot until user explicitly writes menu', async () => {
    const config = makeConfig();
    const store = createMemoryStore();
    const unaspao = makeMockUnaspao();
    const now = new Date('2030-03-04T12:00:00Z');

    const handoff = await handleIncomingMessage({ phone: '584123333333', pushName: 'Valeria', text: '4', config, unaspao, store, now });
    assert.match(handoff.reply, /Le aviso a \*Paola\*/);
    assert.match(handoff.ownerNotification, /pidió hablar contigo/);

    const silenced = await handleIncomingMessage({ phone: '584123333333', pushName: 'Valeria', text: 'Aquí te mando mi foto', config, unaspao, store, now });
    assert.equal(silenced.reply, null);

    const resumed = await handleIncomingMessage({ phone: '584123333333', pushName: 'Valeria', text: 'menu', config, unaspao, store, now });
    assert.match(resumed.reply, /Bienvenida a \*Uñaspao\*/);
});

test('parseEvolutionWebhook ignores groups, own messages, and ignored numbers', () => {
    assert.equal(
        parseEvolutionWebhook({
            event: 'messages.upsert',
            data: { key: { remoteJid: '12345@g.us', fromMe: false }, message: { conversation: 'Hola grupo' } },
        }),
        null
    );
    assert.equal(
        parseEvolutionWebhook({
            event: 'messages.upsert',
            data: { key: { remoteJid: '584121111111@s.whatsapp.net', fromMe: true }, message: { conversation: 'Hola yo' } },
        }),
        null
    );
    assert.equal(
        parseEvolutionWebhook(
            {
                event: 'messages.upsert',
                data: { key: { remoteJid: '584129999999@s.whatsapp.net', fromMe: false }, message: { conversation: 'Hola' } },
            },
            ['584129999999']
        ),
        null
    );

    const parsed = parseEvolutionWebhook({
        event: 'messages.upsert',
        instance: 'paola',
        data: {
            key: { remoteJid: '584121234567@s.whatsapp.net', fromMe: false, id: 'MSG1' },
            pushName: 'Ana',
            message: { extendedTextMessage: { text: '  quiero cita  ' } },
        },
    });
    assert.deepEqual(parsed, {
        instance: 'paola',
        phone: '584121234567',
        pushName: 'Ana',
        text: 'quiero cita',
        messageId: 'MSG1',
    });
});

test('resolveTenantConfig loads studio settings dynamically by Evolution instance', async () => {
    clearTenantCache();
    const base = loadConfig({
        UNASPAO_API_URL: 'https://paola-car3.onrender.com',
        ADMIN_API_TOKEN: 'secret-token',
        EVOLUTION_API_URL: 'https://evo.example.com',
        EVOLUTION_API_KEY: 'evo-key',
    });

    const mockFetch = async (url) => {
        assert.match(url, /\/api\/v1\/integrations\/bots\/by-instance\/studio_maria$/);
        return {
            ok: true,
            async json() {
                return {
                    studio_ulid: '01MARIAULID',
                    evolution_instance: 'studio_maria',
                    studio_name: 'María Nails',
                    owner_name: 'María',
                    owner_whatsapp: '584141112233',
                    address: 'CC Sambil',
                    instagram: '@marianails',
                    maintenance_days: 21,
                    schedule: { utc_offset: '-04:00', open_hour: 10, close_hour: 19, work_days: [1, 2, 3, 4, 5] },
                };
            },
        };
    };

    const tenant = await resolveTenantConfig('studio_maria', base, mockFetch);
    assert.equal(tenant.unaspao.studioUlid, '01MARIAULID');
    assert.equal(tenant.evolution.instance, 'studio_maria');
    assert.equal(tenant.studio.name, 'María Nails');
    assert.equal(tenant.schedule.openHour, 10);
});

test('handleWithGemini calls Render tools to check catalog and book appointment naturally', async () => {
    const config = { ...makeConfig(), gemini: { apiKey: 'test-key', model: 'gemini-2.5-flash' } };
    const store = createMemoryStore();
    const unaspao = makeMockUnaspao();
    const now = new Date('2030-03-04T12:00:00Z');

    let calls = 0;
    const mockFetch = async () => {
        calls += 1;
        if (calls === 1) {
            return {
                ok: true,
                async json() {
                    return {
                        candidates: [
                            {
                                content: {
                                    parts: [
                                        {
                                            functionCall: {
                                                name: 'agendar_cita',
                                                args: {
                                                    service_id: 'svc_acrylic',
                                                    service_name: 'Set Acrílico',
                                                    nombre_clienta: 'Camila',
                                                    fecha_hora_iso: '2030-03-04T15:00:00-04:00',
                                                    hora_legible: 'Lunes 4 mar a las 3:00 PM',
                                                    precio_cotizado: 30,
                                                },
                                            },
                                        },
                                    ],
                                },
                            },
                        ],
                    };
                },
            };
        }
        return {
            ok: true,
            async json() {
                return {
                    candidates: [
                        {
                            content: {
                                parts: [{ text: '¡Listo, Camila! ✨ Tu cita de *Set Acrílico* quedó agendada para el lunes a las 3:00 PM 💖' }],
                            },
                        },
                    ],
                };
            },
        };
    };

    const result = await handleWithGemini({
        phone: '584121111111',
        pushName: 'Camila',
        text: 'Agéndame acrílico hoy a las 3 pm, soy Camila',
        config,
        unaspao,
        store,
        now,
        fetchImpl: mockFetch,
    });

    assert.equal(calls, 2);
    assert.match(result.reply, /Listo, Camila/);
    assert.match(result.ownerNotification, /Asistente IA/);
    assert.equal(unaspao.created.length, 1);
    assert.equal(unaspao.created[0].serviceUlid, 'svc_acrylic');
});
