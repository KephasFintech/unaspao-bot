import readline from 'node:readline';
import { loadConfig } from '../lib/config.js';
import { createUnaspaoClient } from '../lib/unaspaoClient.js';
import { createMemoryStore } from '../lib/sessionStore.js';
import { handleIncomingMessage } from '../lib/botFlow.js';

const config = loadConfig();
const store = createMemoryStore();
const phone = '584129999999';
const pushName = 'María Prueba';

// Uses live Render API when STUDIO_ULID + ADMIN_API_TOKEN are set; otherwise runs with demo catalog
const isLive = Boolean(config.unaspao.studioUlid && config.unaspao.token);
const unaspao = isLive
    ? createUnaspaoClient(config)
    : {
          async getCatalog() {
              return {
                  currency: { symbol: '$', decimal_places: 2 },
                  services: [
                      { id: 'svc_1', name: 'Set Acrílico Cat-Eye', duration_minutes: 120, public_price: 30 },
                      { id: 'svc_2', name: 'Semipermanente', duration_minutes: 60, public_price: 15 },
                      { id: 'svc_3', name: 'Mantenimiento 21 días', duration_minutes: 90, public_price: 22 },
                  ],
              };
          },
          async getBusySlots() {
              return { busy: [] };
          },
          async createAppointment(payload) {
              console.log('\n[DEMO API] Cita creada ->', payload);
              return { ulid: 'demo_ulid', service_name: 'Set Acrílico Cat-Eye', status: 'pending' };
          },
      };

console.log('======================================================');
console.log(`  Simulador WhatsApp Bot — ${config.studio.name}`);
console.log(`  Modo: ${isLive ? 'EN VIVO (Render)' : 'DEMO LOCAL (sin .env)'}`);
console.log('  Escribe "hola" para comenzar, o Ctrl+C para salir.');
console.log('======================================================\n');

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'Clienta > ' });
rl.prompt();

rl.on('line', async (line) => {
    const text = line.trim();
    if (!text) {
        rl.prompt();
        return;
    }

    try {
        const res = await handleIncomingMessage({ phone, pushName, text, config, unaspao, store });
        if (res.reply) {
            console.log('\n🤖 Bot:\n' + res.reply + '\n');
        } else {
            console.log('\n_(Bot en pausa porque la clienta pidió hablar con Paola. Escribe "menu" para reactivar.)_\n');
        }
        if (res.ownerNotification) {
            console.log('📲 [Aviso para Paola]:\n' + res.ownerNotification + '\n');
        }
    } catch (err) {
        console.error('\n❌ Error:', err.message, '\n');
    }

    rl.prompt();
});
