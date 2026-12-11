import { formatTime, freeSlotsForDay, fromLocal, localParts, toOffsetIso, upcomingWorkDays } from './time.js';

const HUMAN_PAUSE_MS = 2 * 60 * 60 * 1000; // 2 hours pause when talking to Paola directly

function normalize(text) {
    return String(text || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim()
        .toLowerCase();
}

function formatPrice(service, currency) {
    if (service.public_price === null || service.public_price === undefined) {
        return 'Consultar precio';
    }
    const symbol = currency?.symbol || '$';
    const dp = Number.isInteger(currency?.decimal_places) ? currency.decimal_places : 2;
    return `${symbol}${Number(service.public_price).toFixed(dp)}`;
}

function formatDuration(minutes) {
    const mins = Number(minutes || 60);
    if (mins < 60) return `${mins} min`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m ? `${h}h ${m}m` : `${h}h`;
}

function mainMenuText(config, greetingName = '') {
    const { name, ownerName } = config.studio;
    const hello = greetingName ? `¡Hola, *${greetingName}*! ✨` : '¡Hola! ✨';
    return [
        `${hello} Bienvenida a *${name}* by ${ownerName}.`,
        '',
        '¿En qué te puedo ayudar hoy? Responde con el *número* de tu opción:',
        '',
        '1️⃣ *Ver servicios y precios*',
        '2️⃣ *Agendar una cita*',
        '3️⃣ *Horarios, ubicación y políticas*',
        `4️⃣ *Hablar directamente con ${ownerName}*`,
    ].join('\n');
}

function policiesText(config) {
    const { name, ownerName, address, instagram, maintenanceDays } = config.studio;
    const { openHour, closeHour } = config.schedule;
    const open = formatTime({ hour: openHour, minute: 0 });
    const close = formatTime({ hour: closeHour, minute: 0 });

    return [
        `📍 *Información de ${name}*`,
        '',
        `🕒 *Horario:* Lunes a Sábado, ${open} — ${close}`,
        `📌 *Ubicación:* ${address}`,
        `📸 *Instagram:* ${instagram}`,
        '',
        '*Políticas de cita:*',
        '• Tolerancia máxima de *15 minutos*.',
        '• Para reprogramar, avísanos al menos *24 horas antes*.',
        `• Mantenimiento recomendado cada *${maintenanceDays} días*.`,
        '• Si tienes un diseño en mente, envíanos tu foto de referencia por aquí.',
        '',
        'Responde *2* para agendar tu cita o *0* para volver al menú.',
    ].join('\n');
}

/**
 * Pure conversational state machine for the Uñaspao WhatsApp Bot.
 * Returns { reply: string | null, ownerNotification?: string | null }.
 */
export async function handleIncomingMessage({ phone, pushName, text, config, unaspao, store, now = new Date() }) {
    const clean = normalize(text);
    const session = (await store.get(phone)) || { step: 'menu' };

    // If paused for human chat with Paola, stay silent unless user explicitly types "menu"
    if (session.pausedUntil && now.getTime() < session.pausedUntil) {
        if (clean === 'menu' || clean === 'inicio' || clean === 'volver') {
            await store.set(phone, { step: 'menu' });
            return { reply: mainMenuText(config, pushName) };
        }
        return { reply: null };
    }

    // Global escape commands from any step
    if (clean === '0' || clean === 'menu' || clean === 'inicio' || clean === 'cancelar' || clean === 'salir') {
        await store.set(phone, { step: 'menu' });
        return { reply: mainMenuText(config, pushName) };
    }

    // ───────── STEP: MAIN MENU ─────────
    if (session.step === 'menu') {
        if (clean === '1' || /precio|servicio|catalogo|lista|cuanto/.test(clean)) {
            return showCatalog(phone, config, unaspao, store);
        }
        if (clean === '2' || /cita|agendar|reservar|turno|hora/.test(clean)) {
            return startBooking(phone, config, unaspao, store);
        }
        if (clean === '3' || /horario|ubicacion|direccion|donde|politica/.test(clean)) {
            await store.set(phone, { step: 'menu' });
            return { reply: policiesText(config) };
        }
        if (clean === '4' || /paola|humano|hablar|asesor|persona/.test(clean)) {
            await store.set(phone, { step: 'human', pausedUntil: now.getTime() + HUMAN_PAUSE_MS });
            return {
                reply: [
                    `💅 ¡Perfecto! Le aviso a *${config.studio.ownerName}* para que te responda personalmente por aquí.`,
                    '',
                    'Cuéntanos lo que necesitas o envíanos tu foto de referencia.',
                    '_(Si luego quieres volver al menú automático, escribe *menu*.)_',
                ].join('\n'),
                ownerNotification: `💬 *${pushName || phone}* (+${phone}) pidió hablar contigo directamente desde el bot.`,
            };
        }

        await store.set(phone, { step: 'menu' });
        return { reply: mainMenuText(config, pushName) };
    }

    // ───────── STEP: CHOOSE SERVICE ─────────
    if (session.step === 'choose_service') {
        const idx = Number.parseInt(clean, 10) - 1;
        const services = session.services || [];
        if (!Number.isInteger(idx) || idx < 0 || idx >= services.length) {
            return {
                reply: `Por favor responde con un número del *1* al *${services.length}* (o *0* para volver al menú).`,
            };
        }

        const chosen = services[idx];
        const days = upcomingWorkDays(config.schedule, now);
        await store.set(phone, {
            step: 'choose_day',
            currency: session.currency,
            service: chosen,
            days,
        });

        const dayLines = days.map((d, i) => `${i + 1}️⃣ ${d.label}`).join('\n');
        return {
            reply: [
                `✨ Elegiste: *${chosen.name}* (${formatPrice(chosen, session.currency)} · ${formatDuration(chosen.duration_minutes)})`,
                '',
                '📅 ¿Qué *día* prefieres? Responde con el número:',
                '',
                dayLines,
                '',
                '_0️⃣ Volver al menú_',
            ].join('\n'),
        };
    }

    // ───────── STEP: CHOOSE DAY ─────────
    if (session.step === 'choose_day') {
        const idx = Number.parseInt(clean, 10) - 1;
        const days = session.days || [];
        if (!Number.isInteger(idx) || idx < 0 || idx >= days.length) {
            return { reply: `Responde con un número del *1* al *${days.length}* para elegir el día (o *0* para volver).` };
        }

        const day = days[idx];
        return loadSlotsForDay(phone, day, session, config, unaspao, store, now);
    }

    // ───────── STEP: CHOOSE SLOT ─────────
    if (session.step === 'choose_slot') {
        if (clean === 'otro' || clean === 'dias' || clean === 'atras') {
            const days = session.days || upcomingWorkDays(config.schedule, now);
            await store.set(phone, { ...session, step: 'choose_day', days });
            const dayLines = days.map((d, i) => `${i + 1}️⃣ ${d.label}`).join('\n');
            return { reply: `📅 Elige otro día:\n\n${dayLines}\n\n_0️⃣ Volver al menú_` };
        }

        const idx = Number.parseInt(clean, 10) - 1;
        const slots = session.slots || [];
        if (!Number.isInteger(idx) || idx < 0 || idx >= slots.length) {
            return {
                reply: `Responde con un número del *1* al *${slots.length}* para elegir tu hora (o escribe *otro* para cambiar de día).`,
            };
        }

        const chosenSlot = slots[idx];
        await store.set(phone, {
            ...session,
            step: 'confirm_name',
            slot: chosenSlot,
        });

        const nameHint = pushName
            ? `Responde *1* para confirmar con el nombre *${pushName}*, o escribe tu *nombre y apellido*.`
            : 'Por último, escribe tu *nombre y apellido* para confirmar tu reserva.';

        return {
            reply: [
                '📝 *Resumen de tu cita:*',
                `• Servicio: *${session.service.name}*`,
                `• Precio: *${formatPrice(session.service, session.currency)}*`,
                `• Día: *${session.day.label}*`,
                `• Hora: *${chosenSlot.label}*`,
                '',
                nameHint,
                '_0️⃣ Cancelar_',
            ].join('\n'),
        };
    }

    // ───────── STEP: CONFIRM NAME & BOOK ─────────
    if (session.step === 'confirm_name') {
        const clientName = clean === '1' && pushName ? pushName : text.trim();
        if (clientName.length < 2) {
            return { reply: 'Escribe tu nombre completo para registrar la cita (o *0* para cancelar).' };
        }

        try {
            const created = await unaspao.createAppointment({
                serviceUlid: session.service.id,
                clientName,
                clientPhone: phone,
                scheduledAt: session.slot.iso,
                quotedPrice: session.service.public_price ?? 0,
            });

            await store.clear(phone);

            return {
                reply: [
                    `✅ *¡Cita registrada con éxito, ${clientName}!*`,
                    '',
                    `💅 *Servicio:* ${created.service_name || session.service.name}`,
                    `📅 *Día:* ${session.day.label}`,
                    `🕒 *Hora:* ${session.slot.label}`,
                    `💵 *Precio:* ${formatPrice(session.service, session.currency)}`,
                    '',
                    `Te esperamos en *${config.studio.name}* ✨`,
                    '_Recuerda: tolerancia máxima de 15 min y avisar 24h antes si necesitas reprogramar._',
                ].join('\n'),
                ownerNotification: [
                    '🔔 *Nueva cita agendada por el Bot*',
                    `• Clienta: *${clientName}* (+${phone})`,
                    `• Servicio: *${session.service.name}* (${formatPrice(session.service, session.currency)})`,
                    `• Fecha: *${session.day.label} — ${session.slot.label}*`,
                    '• Estado: _Pendiente en Finanzas (lista para confirmar pago cuando asista)_',
                ].join('\n'),
            };
        } catch (err) {
            if (err.status === 409 || err.code === 'slot_taken') {
                return loadSlotsForDay(
                    phone,
                    session.day,
                    session,
                    config,
                    unaspao,
                    store,
                    now,
                    '⚠️ Ese horario acaba de ocuparse hace un momento. Te muestro las horas libres actualizadas:'
                );
            }
            throw err;
        }
    }

    await store.set(phone, { step: 'menu' });
    return { reply: mainMenuText(config, pushName) };
}

async function showCatalog(phone, config, unaspao, store) {
    const catalog = await unaspao.getCatalog();
    const services = catalog?.services || [];
    await store.set(phone, { step: 'menu' });

    if (!services.length) {
        return {
            reply: `Todavía estamos actualizando nuestra lista de servicios. Escribe *4* para hablar con *${config.studio.ownerName}*.`,
        };
    }

    const lines = services.map(
        (s, i) => `${i + 1}. *${s.name}* — ${formatPrice(s, catalog.currency)} _(${formatDuration(s.duration_minutes)})_`
    );

    return {
        reply: [
            `💅 *Servicios y Precios — ${config.studio.name}*`,
            '',
            ...lines,
            '',
            'Responde *2* para agendar una cita o *0* para volver al menú.',
        ].join('\n'),
    };
}

async function startBooking(phone, config, unaspao, store) {
    const catalog = await unaspao.getCatalog();
    const services = catalog?.services || [];

    if (!services.length) {
        await store.set(phone, { step: 'menu' });
        return {
            reply: `Por ahora agenda directamente con *${config.studio.ownerName}* respondiendo *4*.`,
        };
    }

    await store.set(phone, {
        step: 'choose_service',
        currency: catalog.currency,
        services,
    });

    const lines = services.map((s, i) => `${i + 1}️⃣ *${s.name}* — ${formatPrice(s, catalog.currency)}`);

    return {
        reply: [
            '📅 *¡Vamos a agendar tu cita!*',
            '',
            '¿Qué servicio te gustaría hacerte? Responde con el *número*:',
            '',
            ...lines,
            '',
            '_0️⃣ Volver al menú_',
        ].join('\n'),
    };
}

async function loadSlotsForDay(phone, day, session, config, unaspao, store, now, prefixNotice = '') {
    const fromUtc = fromLocal({ ...day, hour: 0, minute: 0 }, config.schedule.utcOffset);
    const toUtc = new Date(fromUtc.getTime() + 24 * 60 * 60 * 1000);

    const { busy = [] } = await unaspao.getBusySlots(fromUtc.toISOString(), toUtc.toISOString());
    const free = freeSlotsForDay(day, session.service.duration_minutes, busy, config.schedule, now);

    if (!free.length) {
        const dayLines = (session.days || []).map((d, i) => `${i + 1}️⃣ ${d.label}`).join('\n');
        await store.set(phone, { ...session, step: 'choose_day' });
        return {
            reply: [
                `😕 No quedan horarios libres el *${day.label}* para *${session.service.name}*.`,
                '',
                'Elige otro día disponible:',
                '',
                dayLines,
                '',
                '_0️⃣ Volver al menú_',
            ].join('\n'),
        };
    }

    const slots = free.map((date) => ({
        iso: toOffsetIso(date, config.schedule.utcOffset),
        label: formatTime(localParts(date, config.schedule.utcOffset)),
    }));

    await store.set(phone, {
        ...session,
        step: 'choose_slot',
        day,
        slots,
    });

    const slotLines = slots.map((s, i) => `${i + 1}️⃣ ${s.label}`).join('\n');
    const parts = [];
    if (prefixNotice) parts.push(prefixNotice, '');
    parts.push(
        `🕒 *Horarios disponibles — ${day.label}*`,
        '',
        slotLines,
        '',
        'Responde con el *número* de tu hora _(o escribe *otro* para cambiar de día)_.'
    );

    return { reply: parts.join('\n') };
}
