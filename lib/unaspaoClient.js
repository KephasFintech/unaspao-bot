/** HTTP client for the Uñaspao Laravel backend (Render). */
export function createUnaspaoClient(config, fetchImpl = globalThis.fetch) {
    const { apiUrl, studioUlid, token } = config.unaspao;

    async function request(path, { method = 'GET', body, auth = false } = {}) {
        const headers = { Accept: 'application/json' };
        if (auth) headers.Authorization = `Bearer ${token}`;
        if (body !== undefined) headers['Content-Type'] = 'application/json';

        const res = await fetchImpl(`${apiUrl}${path}`, {
            method,
            headers,
            body: body !== undefined ? JSON.stringify(body) : undefined,
        });

        const text = await res.text();
        const json = text ? safeJson(text) : null;

        if (!res.ok) {
            const err = new Error(json?.message || `Uñaspao API HTTP ${res.status}`);
            err.status = res.status;
            err.code = json?.code || null;
            err.payload = json;
            throw err;
        }

        return json;
    }

    return {
        getCatalog() {
            return request(`/api/v1/public/studios/${studioUlid}/catalog`);
        },

        getBusySlots(fromIso, toIso) {
            const qs = new URLSearchParams({ from: fromIso, to: toIso }).toString();
            return request(`/api/v1/integrations/studios/${studioUlid}/appointments/busy?${qs}`, { auth: true });
        },

        createAppointment({ serviceUlid, clientName, clientPhone, scheduledAt, quotedPrice }) {
            return request(`/api/v1/integrations/studios/${studioUlid}/appointments`, {
                method: 'POST',
                auth: true,
                body: {
                    service_ulid: serviceUlid,
                    client_name: clientName,
                    client_phone: clientPhone,
                    scheduled_at: scheduledAt,
                    quoted_price: quotedPrice,
                },
            });
        },

        getMaintenanceDue() {
            return request(`/api/v1/integrations/studios/${studioUlid}/maintenance-due`, { auth: true });
        },

        markMaintenanceReminded(appointmentUlid) {
            return request(`/api/v1/integrations/studios/${studioUlid}/appointments/${appointmentUlid}/reminded`, {
                method: 'POST',
                auth: true,
            });
        },
    };
}

function safeJson(text) {
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}
