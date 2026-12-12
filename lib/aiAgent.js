import { formatTime, freeSlotsForDay, fromLocal, localParts, toOffsetIso, upcomingWorkDays } from './time.js';

const HUMAN_PAUSE_MS = 2 * 60 * 60 * 1000;
const MAX_HISTORY_TURNS = 14;
const MAX_TOOL_ROUNDS = 4;
const PROMPT_VERSION = 2;

const TOOL_DECLARATIONS = [
    {
        name: 'ver_servicios_y_precios',
        description: 'Obtiene la lista actualizada en vivo de servicios, duraciones y precios del estudio.',
    },
    {
        name: 'consultar_disponibilidad',
        description:
            'Consulta los horarios libres reales del estudio para una fecha específica (YYYY-MM-DD) y duración en minutos.',
        parameters: {
            type: 'OBJECT',
            properties: {
                fecha: { type: 'STRING', description: 'Fecha local en formato YYYY-MM-DD, por ejemplo 2026-12-12' },
                duracion_minutos: { type: 'INTEGER', description: 'Duración del servicio en minutos (por defecto 60)' },
            },
            required: ['fecha'],
        },
    },
    {
        name: 'agendar_cita',
        description:
            'Registra una cita confirmada en el sistema de Finanzas del estudio. Solo úsala cuando la clienta ya eligió servicio, fecha, hora exacta disponible y confirmó su nombre.',
        parameters: {
            type: 'OBJECT',
            properties: {
                service_id: { type: 'STRING', description: 'ID (ulid) exacto del servicio devuelto por ver_servicios_y_precios' },
                service_name: { type: 'STRING', description: 'Nombre del servicio' },
                nombre_clienta: { type: 'STRING', description: 'Nombre completo de la clienta' },
                fecha_hora_iso: {
                    type: 'STRING',
                    description: 'Fecha y hora exacta en formato ISO devuelto por consultar_disponibilidad (ej. 2026-12-12T15:00:00-04:00)',
                },
                hora_legible: { type: 'STRING', description: 'Fecha y hora legible para el aviso (ej. Sábado 12 dic a las 3:00 PM)' },
                precio_cotizado: { type: 'NUMBER', description: 'Precio público del servicio (0 si es consultar)' },
            },
            required: ['service_id', 'nombre_clienta', 'fecha_hora_iso'],
        },
    },
    {
        name: 'transferir_a_humana',
        description:
            'Pausa el asistente automático por 2 horas y avisa a la dueña del estudio para que atienda personalmente (útil para diseños personalizados con foto, consultas delicadas o si la clienta pide hablar directamente con ella).',
        parameters: {
            type: 'OBJECT',
            properties: {
                motivo: { type: 'STRING', description: 'Resumen breve de lo que necesita la clienta' },
            },
            required: ['motivo'],
        },
    },
];

function buildSystemInstruction(config, pushName, now) {
    const today = localParts(now, config.schedule.utcOffset);
    const days = upcomingWorkDays(config.schedule, now);
    const pad = (n) => String(n).padStart(2, '0');
    const todayIso = `${today.year}-${pad(today.month + 1)}-${pad(today.day)}`;
    const nowTime = formatTime(today);
    const open = formatTime({ hour: config.schedule.openHour, minute: 0 });
    const close = formatTime({ hour: config.schedule.closeHour, minute: 0 });
    const upcomingList = days.map((d) => `- ${d.label} (${d.year}-${pad(d.month + 1)}-${pad(d.day)})`).join('\n');

    return [
        `Eres *${config.studio.ownerName}*, la dueña y manicurista de *${config.studio.name}*.`,
        'IMPORTANTE: Habla SIEMPRE en PRIMERA PERSONA ("yo", "mi estudio", "te atiendo", "te agendo", "me avisas").',
        'PROHIBIDO: NUNCA digas que eres un bot, IA, asistente virtual, ni menciones "mi sistema", "mi plataforma", "base de datos" o fallos técnicos. Tampoco hables de ti misma en tercera persona.',
        '',
        'Tu forma de hablar por WhatsApp:',
        '- Cálida, cercana, femenina y natural, como una manicurista real escribiendo desde su teléfono (ej: "¡Hola bella! ✨", "Claro que sí", "Te aparto esa hora de una vez", "Me avisas cualquier cosa 💖").',
        '- Mensajes cortos y fluidos (1 a 3 líneas por mensaje, sin testamentos ni sonar formal como "estimada clienta").',
        '- Usa negritas de WhatsApp (*texto*) y 1 o 2 emojis sutiles (✨, 💅, 💖) sin exagerar.',
        '- NUNCA respondas con menús numerados robóticos tipo "Responde con el número 1, 2, 3".',
        `- Nombre de WhatsApp de quien escribe (úsalo con naturalidad si es un nombre real de persona, ignóralo si parece un negocio o apodo raro): ${pushName || 'No visible'}.`,
        '',
        'Datos de mi estudio:',
        `- Hoy es: ${todayIso}, hora actual: ${nowTime} (UTC${config.schedule.utcOffset}).`,
        `- Mi horario: ${open} a ${close}.`,
        `- Ubicación: ${config.studio.address}`,
        `- Mi Instagram: ${config.studio.instagram || 'No configurado'}`,
        `- Mis políticas: doy 15 min de tolerancia, si necesitas cambiar la cita me avisas con 24 horas de anticipación, y recomiendo mantenimiento cada ${config.studio.maintenanceDays} días para cuidar tu uña natural.`,
        '- Mis próximos días laborales:',
        upcomingList,
        '',
        'Reglas estrictas al usar herramientas:',
        '1. NUNCA inventes servicios ni precios: llama siempre a `ver_servicios_y_precios` antes de dar precios. Si la lista viene vacía, responde con naturalidad sin mencionar errores: "Ahorita estoy actualizando mi lista de precios ✨ Cuéntame qué técnica o diseño te gustaría hacerte y te digo el precio de una vez 💖".',
        '2. NUNCA prometas una hora sin llamar primero a `consultar_disponibilidad` para esa fecha.',
        '3. Antes de llamar a `agendar_cita`, confirma el servicio exacto, el día, la hora libre y el nombre de la clienta.',
        '4. Si la clienta envía una foto para cotizar un diseño muy personalizado o pide una consulta especial que prefieres ver tú misma, llama a `transferir_a_humana` y dile con naturalidad algo como "Dame un momentico que estoy en mesa y ya te reviso eso personalmente 💖".',
    ].join('\n');
}

function parseLocalDate(yyyyMmDd) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(yyyyMmDd || '').trim());
    if (!m) return null;
    return { year: Number(m[1]), month: Number(m[2]) - 1, day: Number(m[3]) };
}

/**
 * Conversational AI Agent powered by Google Gemini (free tier supported) with real Render tools.
 * Returns { reply: string | null, ownerNotification?: string | null }.
 */
export async function handleWithGemini({
    phone,
    pushName,
    text,
    config,
    unaspao,
    store,
    now = new Date(),
    fetchImpl = globalThis.fetch,
}) {
    const session = (await store.get(phone)) || {};
    const clean = String(text || '').trim().toLowerCase();

    // Respect human handoff pause unless user asks to reactivate assistant
    if (session.pausedUntil && now.getTime() < session.pausedUntil) {
        if (clean === 'menu' || clean === 'asistente' || clean === 'bot') {
            await store.set(phone, { history: [] });
        } else {
            return { reply: null };
        }
    }

    const history =
        session.promptVersion === PROMPT_VERSION && Array.isArray(session.history)
            ? session.history.slice(-MAX_HISTORY_TURNS)
            : [];
    const contents = [...history, { role: 'user', parts: [{ text }] }];
    const systemInstruction = { parts: [{ text: buildSystemInstruction(config, pushName, now) }] };

    let ownerNotification = null;
    let pausedUntil = null;
    let finalReply = '';

    for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
        const data = await callGemini({
            apiKey: config.gemini.apiKey,
            model: config.gemini.model,
            systemInstruction,
            contents,
            fetchImpl,
        });

        const candidate = data?.candidates?.[0];
        const parts = candidate?.content?.parts || [];
        const functionCalls = parts.filter((p) => p.functionCall);

        if (!functionCalls.length) {
            finalReply = parts
                .map((p) => p.text || '')
                .join('\n')
                .trim();
            break;
        }

        // Record model's tool call turn
        contents.push({ role: 'model', parts });

        // Execute requested tools against Render API
        const toolResponses = [];
        for (const part of functionCalls) {
            const { name, args = {} } = part.functionCall;
            const out = await executeTool({ name, args, phone, pushName, config, unaspao, now });
            if (out.ownerNotification) ownerNotification = out.ownerNotification;
            if (out.pausedUntil) pausedUntil = out.pausedUntil;
            toolResponses.push({
                functionResponse: {
                    name,
                    response: out.result,
                },
            });
        }

        contents.push({ role: 'user', parts: toolResponses });
    }

    if (!finalReply) {
        throw new Error('Gemini returned an empty response');
    }

    // Persist compact user/model text turns for natural multi-turn memory
    const updatedHistory = [
        ...history,
        { role: 'user', parts: [{ text }] },
        { role: 'model', parts: [{ text: finalReply }] },
    ].slice(-MAX_HISTORY_TURNS);

    await store.set(phone, {
        promptVersion: PROMPT_VERSION,
        history: updatedHistory,
        ...(pausedUntil ? { pausedUntil } : {}),
    });

    return { reply: finalReply, ownerNotification };
}

async function executeTool({ name, args, phone, pushName, config, unaspao, now }) {
    if (name === 'ver_servicios_y_precios') {
        const catalog = await unaspao.getCatalog();
        return {
            result: {
                studio: catalog?.studio?.name || config.studio.name,
                currency: catalog?.currency || { symbol: '$', code: 'USD' },
                services: catalog?.services || [],
            },
        };
    }

    if (name === 'consultar_disponibilidad') {
        const day = parseLocalDate(args.fecha);
        if (!day) {
            return { result: { error: 'Formato de fecha inválido. Usa YYYY-MM-DD.' } };
        }
        const weekday = new Date(Date.UTC(day.year, day.month, day.day)).getUTCDay();
        if (!config.schedule.workDays.includes(weekday)) {
            return { result: { fecha: args.fecha, disponible: false, motivo: 'Ese día el estudio no labora.', horarios: [] } };
        }

        const fromUtc = fromLocal({ ...day, hour: 0, minute: 0 }, config.schedule.utcOffset);
        const toUtc = new Date(fromUtc.getTime() + 24 * 60 * 60 * 1000);
        const { busy = [] } = await unaspao.getBusySlots(fromUtc.toISOString(), toUtc.toISOString());
        const free = freeSlotsForDay(day, Number(args.duracion_minutos || 60), busy, config.schedule, now);

        return {
            result: {
                fecha: args.fecha,
                disponible: free.length > 0,
                horarios: free.map((d) => ({
                    iso: toOffsetIso(d, config.schedule.utcOffset),
                    hora: formatTime(localParts(d, config.schedule.utcOffset)),
                })),
            },
        };
    }

    if (name === 'agendar_cita') {
        try {
            const created = await unaspao.createAppointment({
                serviceUlid: args.service_id,
                clientName: args.nombre_clienta || pushName || 'Clienta WhatsApp',
                clientPhone: phone,
                scheduledAt: args.fecha_hora_iso,
                quotedPrice: Number(args.precio_cotizado || 0),
            });

            const label = args.hora_legible || args.fecha_hora_iso;
            return {
                result: {
                    agendada: true,
                    ulid: created.ulid,
                    service_name: created.service_name,
                    client_name: created.client_name,
                },
                ownerNotification: [
                    '🔔 *Nueva cita agendada por tu Asistente IA*',
                    `• Clienta: *${created.client_name}* (+${phone})`,
                    `• Servicio: *${created.service_name || args.service_name}*`,
                    `• Fecha: *${label}*`,
                    '• Estado: _Pendiente en Finanzas (lista para confirmar pago)_',
                ].join('\n'),
            };
        } catch (err) {
            if (err.status === 409 || err.code === 'slot_taken') {
                return { result: { agendada: false, error: 'slot_taken', message: 'Ese horario acaba de ocuparse. Ofrece otra hora disponible.' } };
            }
            return { result: { agendada: false, error: err.message } };
        }
    }

    if (name === 'transferir_a_humana') {
        const motivo = String(args.motivo || 'Solicitó atención directa');
        return {
            result: { transferida: true, pausado_horas: 2 },
            pausedUntil: now.getTime() + HUMAN_PAUSE_MS,
            ownerNotification: `💬 *${pushName || phone}* (+${phone}) necesita hablar contigo directamente.\n• Motivo: _${motivo}_`,
        };
    }

    return { result: { error: `Herramienta desconocida: ${name}` } };
}

async function callGemini({ apiKey, model, systemInstruction, contents, fetchImpl }) {
    const candidates = [
        ...new Set([model, 'gemini-flash-lite-latest', 'gemini-2.5-flash-lite', 'gemini-flash-latest', 'gemini-3-flash-preview'].filter(Boolean)),
    ];
    let lastErr = null;

    for (const candidateModel of candidates) {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(candidateModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;

        const res = await fetchImpl(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                systemInstruction,
                contents,
                tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
                generationConfig: {
                    temperature: 0.7,
                    maxOutputTokens: 500,
                },
            }),
        });

        const json = await res.json().catch(() => null);
        if (res.ok) {
            return json;
        }

        const msg = json?.error?.message || `Gemini HTTP ${res.status}`;
        const err = new Error(msg);
        err.status = res.status;
        lastErr = err;

        // Retry next model alias if this one is retired, not found, or has 0 free quota
        if (res.status === 404 || res.status === 429 || /no longer available|not found|deprecated|quota/i.test(msg)) {
            continue;
        }
        throw err;
    }

    throw lastErr || new Error('No Gemini model available');
}

/**
 * Free ultra-fast AI Agent powered by Groq (Llama 3.3 70B — free tier, no credit card, works worldwide).
 * Shares the exact same system prompt, session memory, and real Render tools.
 */
export async function handleWithGroq({
    phone,
    pushName,
    text,
    config,
    unaspao,
    store,
    now = new Date(),
    fetchImpl = globalThis.fetch,
}) {
    const session = (await store.get(phone)) || {};
    const clean = String(text || '').trim().toLowerCase();

    if (session.pausedUntil && now.getTime() < session.pausedUntil) {
        if (clean === 'menu' || clean === 'asistente' || clean === 'bot') {
            await store.set(phone, { history: [] });
        } else {
            return { reply: null };
        }
    }

    const history =
        session.promptVersion === PROMPT_VERSION && Array.isArray(session.history)
            ? session.history
                  .slice(-MAX_HISTORY_TURNS)
                  .map((h) => ({
                      role: h.role === 'model' ? 'assistant' : h.role,
                      content: h.content ?? h.parts?.map((p) => p.text || '').join('\n') ?? '',
                  }))
                  .filter((h) => h.content)
            : [];

    const tools = TOOL_DECLARATIONS.map((t) => ({
        type: 'function',
        function: {
            name: t.name,
            description: t.description,
            parameters: t.parameters
                ? {
                      type: 'object',
                      properties: Object.fromEntries(
                          Object.entries(t.parameters.properties || {}).map(([k, v]) => [
                              k,
                              { ...v, type: String(v.type || 'string').toLowerCase() },
                          ])
                      ),
                      required: t.parameters.required || [],
                  }
                : { type: 'object', properties: {} },
        },
    }));

    const messages = [
        { role: 'system', content: buildSystemInstruction(config, pushName, now) },
        ...history,
        { role: 'user', content: text },
    ];

    let ownerNotification = null;
    let pausedUntil = null;
    let finalReply = '';

    for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
        const res = await fetchImpl('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${config.groq.apiKey}`,
            },
            body: JSON.stringify({
                model: config.groq.model,
                messages,
                tools,
                tool_choice: 'auto',
                temperature: 0.7,
                max_tokens: 500,
            }),
        });

        const json = await res.json().catch(() => null);
        if (!res.ok) {
            throw new Error(json?.error?.message || `Groq HTTP ${res.status}`);
        }

        const msg = json?.choices?.[0]?.message;
        const toolCalls = msg?.tool_calls || [];

        if (!toolCalls.length) {
            finalReply = String(msg?.content || '').trim();
            break;
        }

        messages.push(msg);

        for (const call of toolCalls) {
            const name = call.function?.name;
            let args = {};
            try {
                args = JSON.parse(call.function?.arguments || '{}');
            } catch {
                args = {};
            }
            const out = await executeTool({ name, args, phone, pushName, config, unaspao, now });
            if (out.ownerNotification) ownerNotification = out.ownerNotification;
            if (out.pausedUntil) pausedUntil = out.pausedUntil;
            messages.push({
                role: 'tool',
                tool_call_id: call.id,
                content: JSON.stringify(out.result),
            });
        }
    }

    if (!finalReply) {
        throw new Error('Groq returned an empty response');
    }

    const updatedHistory = [
        ...history,
        { role: 'user', content: text },
        { role: 'assistant', content: finalReply },
    ].slice(-MAX_HISTORY_TURNS);

    await store.set(phone, {
        promptVersion: PROMPT_VERSION,
        history: updatedHistory,
        ...(pausedUntil ? { pausedUntil } : {}),
    });

    return { reply: finalReply, ownerNotification };
}
