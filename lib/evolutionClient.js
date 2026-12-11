/**
 * Evolution API v1 & v2 adapter:
 *  - Parses incoming MESSAGES_UPSERT webhooks cleanly.
 *  - Ignores own messages, groups (@g.us), status broadcasts, and ignored numbers.
 *  - Sends WhatsApp text messages via Evolution API.
 */
export function parseEvolutionWebhook(body, ignoreNumbers = []) {
    if (!body || typeof body !== 'object') return null;

    const event = String(body.event || '').toLowerCase();
    if (event && event !== 'messages.upsert' && event !== 'messages_upsert') {
        return null;
    }

    // Evolution v2 sends data as an object; some v1 setups send data as an array
    const item = Array.isArray(body.data) ? body.data[0] : body.data;
    if (!item || !item.key) return null;

    const key = item.key;
    const remoteJid = String(key.remoteJid || '');

    // Ignore outgoing messages, group chats, and WhatsApp Status broadcasts
    if (key.fromMe === true) return null;
    if (!remoteJid || remoteJid.endsWith('@g.us') || remoteJid === 'status@broadcast') return null;

    const phone = remoteJid.replace(/@.*/, '').replace(/\D/g, '');
    if (!phone || ignoreNumbers.includes(phone)) return null;

    const msg = item.message || {};
    const text = (
        msg.conversation ||
        msg.extendedTextMessage?.text ||
        msg.buttonsResponseMessage?.selectedDisplayText ||
        msg.listResponseMessage?.title ||
        msg.imageMessage?.caption ||
        ''
    ).trim();

    if (!text) return null;

    return {
        instance: String(body.instance || '').trim(),
        phone,
        pushName: String(item.pushName || '').trim(),
        text,
        messageId: String(key.id || ''),
    };
}

export function createEvolutionClient(config, fetchImpl = globalThis.fetch) {
    const { apiUrl, instance: defaultInstance, apiKey, version } = config.evolution;

    async function sendText(phone, text, instanceOverride = '') {
        const instance = instanceOverride || defaultInstance;
        const cleanPhone = String(phone || '').replace(/\D/g, '');
        if (!cleanPhone || !apiUrl || !instance) return { skipped: true };

        const endpoint = `${apiUrl}/message/sendText/${encodeURIComponent(instance)}`;
        const payload =
            version === 1
                ? {
                      number: cleanPhone,
                      options: { delay: 1200, presence: 'composing' },
                      textMessage: { text },
                  }
                : {
                      number: cleanPhone,
                      text,
                      delay: 1200,
                  };

        const res = await fetchImpl(endpoint, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                apikey: apiKey,
            },
            body: JSON.stringify(payload),
        });

        if (!res.ok) {
            const detail = await res.text().catch(() => '');
            throw new Error(`Evolution API HTTP ${res.status}: ${detail.slice(0, 200)}`);
        }

        return res.json().catch(() => ({ ok: true }));
    }

    return { sendText };
}
