const express = require('express');
const fs = require('fs');
const {
  Client,
  GatewayIntentBits,
  ChannelType,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  Events
} = require('discord.js');

const TOKEN = process.env.DISCORD_TOKEN;
const BANS_FORUM_ID = process.env.BANS_FORUM_CHANNEL_ID;
const MOD_PERMS_CHANNEL_ID = process.env.MOD_PERMS_CHANNEL_ID;
const PORT = process.env.PORT || 3000;

const DB_FILE = './database.json';
let db = {
  players: {},     // id -> { name, threadId, messageId, banExpireTs, canPublish }
  catalog: []      // { name, author, fileName, url }
};

if (fs.existsSync(DB_FILE)) {
  try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch (e) {}
}
function saveDb() {
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent
  ]
});

function buildBanRow(playerId, isBanned) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`toggle_ban_${playerId}`)
      .setLabel(isBanned ? 'Ban: ON (Toca para desbanear)' : 'Ban: OFF')
      .setStyle(isBanned ? ButtonStyle.Danger : ButtonStyle.Secondary)
  );
}

function formatRemaining(expireTs) {
  if (expireTs === -1) return 'PERMANENTE';
  const rem = Math.max(0, Math.floor((expireTs - Date.now()) / 1000));
  const d = Math.floor(rem / 86400);
  const h = Math.floor((rem % 86400) / 3600);
  const m = Math.floor((rem % 3600) / 60);
  const s = rem % 60;
  return `${d}d : ${h}h : ${m}m : ${s}s`;
}

async function ensurePlayerForumThread(playerId, playerName) {
  const idStr = String(playerId);
  if (!db.players[idStr]) {
    db.players[idStr] = {
      name: playerName,
      threadId: null,
      messageId: null,
      banExpireTs: 0,
      canPublish: (idStr === '10')
    };
  } else if (playerName && playerName !== 'Player') {
    db.players[idStr].name = playerName;
  }

  const p = db.players[idStr];
  if (!p.threadId && BANS_FORUM_ID) {
    try {
      const forum = await client.channels.fetch(BANS_FORUM_ID);
      if (forum && forum.type === ChannelType.GuildForum) {
        const thread = await forum.threads.create({
          name: `[ID-${idStr}] ${p.name}`,
          message: {
            content: `**Jugador:** ${p.name}\n**ID del Juego:** \`ID-${idStr}\`\n**Permiso Tienda Mods:** ${p.canPublish ? 'SI' : 'NO'}\n**Estado:** Limpio`,
            components: [buildBanRow(idStr, false)]
          }
        });
        const starterMsg = await thread.fetchStarterMessage();
        p.threadId = thread.id;
        p.messageId = starterMsg ? starterMsg.id : null;
      }
    } catch (err) {
      console.error('Error creando hilo en foro bans:', err.message);
    }
  }
  saveDb();
}

// Revisar cada 5 segundos si algún temporizador de baneo llegó a 0
setInterval(async () => {
  const now = Date.now();
  let changed = false;

  for (const [idStr, p] of Object.entries(db.players)) {
    if (p.banExpireTs > 0 && now >= p.banExpireTs) {
      p.banExpireTs = 0;
      changed = true;
      try {
        if (p.threadId && p.messageId) {
          const thread = await client.channels.fetch(p.threadId);
          const msg = await thread.messages.fetch(p.messageId);
          await msg.edit({
            content: `**Jugador:** ${p.name}\n**ID del Juego:** \`ID-${idStr}\`\n**Permiso Tienda Mods:** ${p.canPublish ? 'SI' : 'NO'}\n**Estado:** Baneo expirado (Temporizador llego a 0)`,
            components: [buildBanRow(idStr, false)]
          });
          await thread.send(`El tiempo de baneo de **${p.name} (ID-${idStr})** llego a 0. Boton cambiado a **Ban: OFF**.`);
        }
      } catch (e) {}
    }
  }
  if (changed) saveDb();
}, 5000);

// Interacciones de botones y formulario Dias:Horas:Minutos:Segundos
client.on(Events.InteractionCreate, async (interaction) => {
  if (interaction.isButton() && interaction.customId.startsWith('toggle_ban_')) {
    const idStr = interaction.customId.replace('toggle_ban_', '');
    const p = db.players[idStr];
    if (!p) return interaction.reply({ content: 'Jugador no encontrado.', ephemeral: true });

    const currentlyBanned = (p.banExpireTs === -1 || p.banExpireTs > Date.now());
    if (currentlyBanned) {
      p.banExpireTs = 0;
      saveDb();
      await interaction.update({
        content: `**Jugador:** ${p.name}\n**ID del Juego:** \`ID-${idStr}\`\n**Permiso Tienda Mods:** ${p.canPublish ? 'SI' : 'NO'}\n**Estado:** Desbaneado manualmente`,
        components: [buildBanRow(idStr, false)]
      });
      return;
    }

    const modal = new ModalBuilder()
      .setCustomId(`modal_ban_${idStr}`)
      .setTitle(`Banear a ${p.name} (ID-${idStr})`);

    const daysInput = new TextInputBuilder()
      .setCustomId('days')
      .setLabel('Dias (0 = sin dias, 9999 = PermBan)')
      .setStyle(TextInputStyle.Short)
      .setValue('0')
      .setRequired(true);

    const hoursInput = new TextInputBuilder()
      .setCustomId('hours')
      .setLabel('Horas')
      .setStyle(TextInputStyle.Short)
      .setValue('0')
      .setRequired(true);

    const minsInput = new TextInputBuilder()
      .setCustomId('mins')
      .setLabel('Minutos')
      .setStyle(TextInputStyle.Short)
      .setValue('10')
      .setRequired(true);

    const secsInput = new TextInputBuilder()
      .setCustomId('secs')
      .setLabel('Segundos')
      .setStyle(TextInputStyle.Short)
      .setValue('0')
      .setRequired(true);

    modal.addComponents(
      new ActionRowBuilder().addComponents(daysInput),
      new ActionRowBuilder().addComponents(hoursInput),
      new ActionRowBuilder().addComponents(minsInput),
      new ActionRowBuilder().addComponents(secsInput)
    );

    await interaction.showModal(modal);
  }

  if (interaction.isModalSubmit() && interaction.customId.startsWith('modal_ban_')) {
    const idStr = interaction.customId.replace('modal_ban_', '');
    const p = db.players[idStr];
    if (!p) return interaction.reply({ content: 'Jugador no encontrado.', ephemeral: true });

    const d = parseInt(interaction.fields.getTextInputValue('days')) || 0;
    const h = parseInt(interaction.fields.getTextInputValue('hours')) || 0;
    const m = parseInt(interaction.fields.getTextInputValue('mins')) || 0;
    const s = parseInt(interaction.fields.getTextInputValue('secs')) || 0;

    if (d >= 9999) {
      p.banExpireTs = -1;
    } else {
      const totalSec = (d * 86400) + (h * 3600) + (m * 60) + s;
      p.banExpireTs = totalSec > 0 ? (Date.now() + totalSec * 1000) : -1;
    }
    saveDb();

    await interaction.update({
      content: `**Jugador:** ${p.name}\n**ID del Juego:** \`ID-${idStr}\`\n**Permiso Tienda Mods:** ${p.canPublish ? 'SI' : 'NO'}\n**Estado:** BANEADO (${formatRemaining(p.banExpireTs)})`,
      components: [buildBanRow(idStr, true)]
    });
  }
});

// Escuchar mensajes en el canal "permisos mods" (ejemplo: "4821 NombreDelJugador" o "quitar 4821")
client.on(Events.MessageCreate, async (message) => {
  if (message.author.bot) return;
  if (message.channelId !== MOD_PERMS_CHANNEL_ID) return;

  const text = message.content.trim();
  const match = text.match(/(\d+)/);
  if (!match) return;

  const idStr = match[1];
  const removePerm = text.toLowerCase().startsWith('quitar');

  if (!db.players[idStr]) {
    db.players[idStr] = { name: text.replace(idStr, '').trim() || `Player_${idStr}`, threadId: null, messageId: null, banExpireTs: 0, canPublish: !removePerm };
  } else {
    db.players[idStr].canPublish = !removePerm;
  }
  saveDb();

  await message.reply(removePerm
    ? `Permiso de publicar mods **RETIRADO** a \`ID-${idStr}\`.`
    : `Permiso de publicar mods **ACTIVADO** para \`ID-${idStr}\` (${db.players[idStr].name}). Ya puede subir su carpeta desde el juego.`);
});

// API HTTP que consulta el APK de sm64excoopdeluxe
const app = express();

app.get('/sync', async (req, res) => {
  const idStr = String(req.query.id || '0');
  const name = String(req.query.name || 'Player');
  if (idStr !== '0') {
    await ensurePlayerForumThread(idStr, name);
  }

  const p = db.players[idStr] || { canPublish: false };
  let out = `MOD_PERM:${p.canPublish ? 1 : 0}\n`;

  const now = Date.now();
  for (const [bId, info] of Object.entries(db.players)) {
    if (info.banExpireTs === -1) {
      out += `${bId}:-1\n`;
    } else if (info.banExpireTs > now) {
      const remSec = Math.ceil((info.banExpireTs - now) / 1000);
      out += `${bId}:${remSec}\n`;
    } else {
      out += `${bId}:0\n`;
    }
  }
  res.type('text/plain').send(out);
});

app.get('/mods_catalog.txt', (req, res) => {
  const lines = db.catalog.map(m => `${m.name}|${m.author}|${m.fileName}|${m.url}`);
  res.type('text/plain').send(lines.join('\n'));
});

app.get('/publish_mod', (req, res) => {
  const idStr = String(req.query.id || '0');
  const author = String(req.query.author || 'Creator');
  const modName = String(req.query.mod || 'CustomMod');
  const p = db.players[idStr];

  if (idStr !== '10' && (!p || !p.canPublish)) {
    return res.status(403).send('NO_PERMISSION');
  }

  db.catalog.push({
    name: modName,
    author: author,
    fileName: `${modName.replace(/[^a-zA-Z0-9_-]/g, '_')}.lua`,
    url: `https://example.com{encodeURIComponent(modName)}.lua`
  });
  saveDb();
  res.send('OK');
});

app.listen(PORT, () => console.log(`Servidor API Ex coop central activo en puerto ${PORT}`));
client.login(TOKEN);
