import { loadConfig } from '../lib/config.js';

export default function handler(_req, res) {
    const config = loadConfig();
    res.status(200).json({
        ok: true,
        service: 'unaspao-bot',
        studio: config.studio.name,
        configured: {
            unaspao: Boolean(config.unaspao.apiUrl && config.unaspao.token),
            evolution: Boolean(config.evolution.apiUrl && config.evolution.apiKey),
            database: Boolean(config.databaseUrl),
            webhookToken: Boolean(config.webhookToken),
            geminiAi: Boolean(config.gemini.apiKey),
            groqAi: Boolean(config.groq.apiKey),
        },
    });
}
