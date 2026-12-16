
require("dotenv").config();

const {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  PermissionFlagsBits,
  MessageFlags
} = require("discord.js");

const fs = require("fs");
const path = require("path");

const client = new Client({
  intents: [GatewayIntentBits.Guilds]
});

const PURPLE = 0x8B5CF6;
const STORE_URL = process.env.STORE_URL || "https://clutchware.mysellauth.com/";
const FILE = path.join(__dirname, "giveaways.json");

const giveaways = new Map();
const pendingGiveaways = new Map();

function saveGiveaways() {
  fs.writeFileSync(FILE, JSON.stringify([...giveaways.values()], null, 2));
}

function loadGiveaways() {
  if (!fs.existsSync(FILE)) return;

  try {
    const saved = JSON.parse(fs.readFileSync(FILE, "utf8"));
    for (const giveaway of saved) {
      if (giveaway.messageId) {
        giveaways.set(giveaway.messageId, giveaway);
      }
    }
  } catch (error) {
    console.error("Giveaway loading error:", error);
  }
}

function parseDuration(input) {
  const match = input.trim().match(/^(\d+)(m|h|d)$/i);
  if (!match) return null;

  const amount = Number(match[1]);
  const multipliers = {
    m: 60000,
    h: 3600000,
    d: 86400000
  };

  const duration = amount * multipliers[match[2].toLowerCase()];

  if (!Number.isSafeInteger(duration) || duration < 60000 || duration > 30 * 86400000) {
    return null;
  }

  return duration;
}

async function getSellAuthProducts() {
  const apiKey = process.env.SELLAUTH_API_KEY;
  const shopId = process.env.SELLAUTH_SHOP_ID;

  if (!apiKey || !shopId) {
    throw new Error("SellAuth API key or Shop ID is missing.");
  }

  const response = await fetch(
    `https://api.sellauth.com/v1/shops/${encodeURIComponent(shopId)}/products`,
    {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json"
      }
    }
  );

  if (!response.ok) {
    throw new Error(`SellAuth returned HTTP ${response.status}`);
  }

  const result = await response.json();
  const products = Array.isArray(result)
    ? result
    : result.products || result.data || result.items || [];

  if (!Array.isArray(products)) {
    throw new Error("Unexpected SellAuth product response.");
  }

  return products
    .filter(product => product && product.id != null)
    .map(product => ({
      id: String(product.id),
      name: String(product.name || product.title || `Product ${product.id}`),
      url: product.url || product.product_url || product.link || STORE_URL,
      image: product.image_url || product.image ||
        product.meta_image_url || product.images?.[0]?.url || null
    }));
}

function makeGiveawayEmbed(giveaway, ended = false) {
  const embed = new EmbedBuilder()
    .setColor(PURPLE)
    .setTitle("🎉 CLUTCHWARE GIVEAWAY")
    .setDescription(
      `**Prize:** ${giveaway.prize}\n\n` +
      `**Winners:** ${giveaway.winnerCount}\n` +
      `**Entries:** ${giveaway.entries.length}\n` +
      (ended
        ? "**Status:** Ended"
        : giveaway.paused ? "**Status:** Paused — entries are temporarily disabled." : `**Ends:** <t:${Math.floor(giveaway.endsAt / 1000)}:R>`) +
      "\n\nClick below to enter for free!\n\n" +
      `[Visit ClutchWare Store](${giveaway.productUrl || STORE_URL})`
    )
    .setFooter({ text: "CLUTCHWARE • Good luck!" })
    .setTimestamp();

  if (giveaway.image) embed.setThumbnail(giveaway.image);

  return embed;
}

function makeGiveawayButtons(giveaway, disabled = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`cw_enter_${giveaway.messageId}`)
      .setLabel(`Enter Giveaway (${giveaway.entries.length})`)
      .setEmoji("🎉")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(disabled)
  );
}

async function finishGiveaway(giveaway) {
  if (giveaway.ended) return;

  giveaway.ended = true;

  const available = [...giveaway.entries];
  const winners = [];

  while (available.length && winners.length < giveaway.winnerCount) {
    const index = Math.floor(Math.random() * available.length);
    winners.push(available.splice(index, 1)[0]);
  }

  giveaway.winners = winners;

  const channel = await client.channels.fetch(giveaway.channelId).catch(() => null);
  const message = channel
    ? await channel.messages.fetch(giveaway.messageId).catch(() => null)
    : null;

  if (message) {
    await message.edit({
      embeds: [makeGiveawayEmbed(giveaway, true)],
      components: [makeGiveawayButtons(giveaway, true)]
    }).catch(console.error);
  }

  if (channel) {
    const announcement = winners.length
      ? `🎉 Congratulations ${winners.map(id => `<@${id}>`).join(", ")}!\nYou won **${giveaway.prize}** from ClutchWare!`
      : `The giveaway for **${giveaway.prize}** ended with no entries.`;

    await channel.send(announcement).catch(console.error);
  }

  saveGiveaways();
}

const commands = [
  new SlashCommandBuilder()
    .setName("giveaway")
    .setDescription("Start a free giveaway using a SellAuth product")
    .addStringOption(option =>
      option.setName("duration")
        .setDescription("Example: 10m, 2h or 1d")
        .setRequired(true))
    .addIntegerOption(option =>
      option.setName("winners")
        .setDescription("Number of winners")
        .setMinValue(1)
        .setMaxValue(20)
        .setRequired(true))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

  new SlashCommandBuilder()
    .setName("end-giveaway")
    .setDescription("End a giveaway early")
    .addStringOption(option =>
      option.setName("message_id")
        .setDescription("Giveaway message ID")
        .setRequired(true))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

  new SlashCommandBuilder()
    .setName("reroll")
    .setDescription("Pick another giveaway winner")
    .addStringOption(option =>
      option.setName("message_id")
        .setDescription("Giveaway message ID")
        .setRequired(true))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

  new SlashCommandBuilder()
    .setName("giveaway-list")
    .setDescription("View active giveaways")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder()
    .setName("giveaway-stats")
    .setDescription("View ClutchWare giveaway statistics")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder()
    .setName("giveaway-entries")
    .setDescription("View entry count and entrants for a giveaway")
    .addStringOption(option => option.setName("message_id").setDescription("Giveaway message ID").setRequired(true))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder()
    .setName("giveaway-history")
    .setDescription("View recently ended and active ClutchWare giveaways")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder().setName("giveaway-winners").setDescription("View the winners of a giveaway").addStringOption(o=>o.setName("message_id").setDescription("Giveaway message ID").setRequired(true)).setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder().setName("giveaway-pause").setDescription("Pause entries and freeze the giveaway timer").addStringOption(o=>o.setName("message_id").setDescription("Giveaway message ID").setRequired(true)).setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder().setName("giveaway-resume").setDescription("Resume a paused giveaway").addStringOption(o=>o.setName("message_id").setDescription("Giveaway message ID").setRequired(true)).setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder().setName("giveaway-delete").setDescription("Delete a giveaway and its message").addStringOption(o=>o.setName("message_id").setDescription("Giveaway message ID").setRequired(true)).setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
  new SlashCommandBuilder().setName("giveaway-edit").setDescription("Change the prize description for a giveaway").addStringOption(o=>o.setName("message_id").setDescription("Giveaway message ID").setRequired(true)).addStringOption(o=>o.setName("prize").setDescription("New prize name").setRequired(true).setMaxLength(200)).setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder().setName("giveaway-settings").setDescription("View giveaway settings and storage information").setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder().setName("giveaway-blacklist").setDescription("Block a member from entering one giveaway").addStringOption(o=>o.setName("message_id").setDescription("Giveaway message ID").setRequired(true)).addUserOption(o=>o.setName("user").setDescription("Member to block").setRequired(true)).setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder().setName("giveaway-unblacklist").setDescription("Allow a member to enter one giveaway again").addStringOption(o=>o.setName("message_id").setDescription("Giveaway message ID").setRequired(true)).addUserOption(o=>o.setName("user").setDescription("Member to unblock").setRequired(true)).setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
].map(command => command.toJSON());

client.once("clientReady", async () => {
  console.log("💜 CLUTCHWARE GIVEAWAY BOT ONLINE!");

  const rest = new REST({ version: "10" }).setToken(process.env.TOKEN);

  await rest.put(
    Routes.applicationGuildCommands(client.user.id, process.env.GUILD_ID),
    { body: commands }
  );

  console.log("💜 Giveaway commands registered!");

  loadGiveaways();

  for (const giveaway of giveaways.values()) {
    if (!giveaway.ended && !giveaway.paused && giveaway.endsAt <= Date.now()) {
      await finishGiveaway(giveaway);
    }
  }

  setInterval(async () => {
    for (const giveaway of giveaways.values()) {
      if (!giveaway.ended && !giveaway.paused && giveaway.endsAt <= Date.now()) {
        await finishGiveaway(giveaway);
      }
    }
  }, 5000);
});

client.on("interactionCreate", async interaction => {
  try {
    // Product selection
    if (
      interaction.isStringSelectMenu() &&
      interaction.customId.startsWith("cw_product_")
    ) {
      const pending = pendingGiveaways.get(interaction.customId);

      if (!pending || pending.userId !== interaction.user.id) {
        return interaction.reply({
          content: "This selection has expired. Run /giveaway again.",
          flags: MessageFlags.Ephemeral
        });
      }

      const product = pending.products.find(
        item => item.id === interaction.values[0]
      );

      if (!product) {
        return interaction.reply({
          content: "Product not found.",
          flags: MessageFlags.Ephemeral
        });
      }

      const giveaway = {
        prize: product.name,
        productId: product.id,
        productUrl: product.url || STORE_URL,
        image: product.image,
        winnerCount: pending.winnerCount,
        channelId: pending.channelId,
        messageId: null,
        endsAt: Date.now() + pending.duration,
        entries: [],
        winners: [],
        ended: false
      };

      // Send first to obtain the real Discord message ID.
      const message = await interaction.channel.send({
        embeds: [makeGiveawayEmbed(giveaway)],
        components: []
      });

      giveaway.messageId = message.id;

      // Now create the button with the real message ID.
      await message.edit({
        embeds: [makeGiveawayEmbed(giveaway)],
        components: [makeGiveawayButtons(giveaway)]
      });

      giveaways.set(message.id, giveaway);
      saveGiveaways();
      pendingGiveaways.delete(interaction.customId);

      return interaction.update({
        content: `💜 Giveaway started for **${product.name}**!`,
        embeds: [],
        components: []
      });
    }

    // Giveaway entry
    if (interaction.isButton() && interaction.customId.startsWith("cw_enter_")) {
      const messageId = interaction.customId.slice("cw_enter_".length);
      const giveaway = giveaways.get(messageId);

      console.log("Giveaway button clicked:", {
        buttonMessageId: messageId,
        storedMessageIds: [...giveaways.keys()],
        found: Boolean(giveaway),
        endsAt: giveaway?.endsAt,
        currentTime: Date.now()
      });

      if (!giveaway) {
        return interaction.reply({
          content: "I couldn't find this giveaway. Please create a new one.",
          flags: MessageFlags.Ephemeral
        });
      }

      if (giveaway.paused) return interaction.reply({ content: "This giveaway is temporarily paused.", flags: MessageFlags.Ephemeral });
      if (giveaway.ended || giveaway.endsAt <= Date.now()) {
        if (!giveaway.ended) await finishGiveaway(giveaway);

        return interaction.reply({
          content: "This giveaway has ended.",
          flags: MessageFlags.Ephemeral
        });
      }

      if ((giveaway.blacklist || []).includes(interaction.user.id)) return interaction.reply({ content: "You are not eligible to enter this giveaway.", flags: MessageFlags.Ephemeral });

      if (giveaway.entries.includes(interaction.user.id)) {
        return interaction.reply({
          content: "You have already entered!",
          flags: MessageFlags.Ephemeral
        });
      }

      giveaway.entries.push(interaction.user.id);
      saveGiveaways();

      await interaction.message.edit({
        embeds: [makeGiveawayEmbed(giveaway)],
        components: [makeGiveawayButtons(giveaway)]
      });

      return interaction.reply({
        content: "🎉 You're entered! Good luck!",
        flags: MessageFlags.Ephemeral
      });
    }

    if (!interaction.isChatInputCommand()) return;

    if (interaction.commandName === "giveaway-settings") {
      const all=[...giveaways.values()];
      return interaction.reply({ephemeral:true,embeds:[new EmbedBuilder().setColor(PURPLE).setTitle("⚙️ CLUTCHWARE GIVEAWAY SETTINGS")
        .setDescription("• Entries are free and limited to one per Discord user per giveaway.\n• Staff can pause, resume, edit, end, reroll and delete giveaways.\n• Per-giveaway entrant blacklist is supported.\n• Records are stored in giveaways.json on the host.\n\n**Recorded giveaways:** "+all.length+"\n**Persistent storage:** attach a persistent disk/volume to the host to retain records across redeploys.")]});
    }
    if (["giveaway-blacklist","giveaway-unblacklist"].includes(interaction.commandName)) {
      const id=interaction.options.getString("message_id",true), user=interaction.options.getUser("user",true);
      const giveaway=giveaways.get(id);
      if (!giveaway) return interaction.reply({content:"Giveaway not found.",flags:MessageFlags.Ephemeral});
      if (giveaway.ended) return interaction.reply({content:"This giveaway has already ended.",flags:MessageFlags.Ephemeral});
      if (!Array.isArray(giveaway.blacklist)) giveaway.blacklist=[];
      if (interaction.commandName==="giveaway-blacklist") {
        if (!giveaway.blacklist.includes(user.id)) giveaway.blacklist.push(user.id);
        giveaway.entries=giveaway.entries.filter(id=>id!==user.id);
      } else giveaway.blacklist=giveaway.blacklist.filter(id=>id!==user.id);
      saveGiveaways();
      const channel=await client.channels.fetch(giveaway.channelId).catch(()=>null);
      const message=channel?.isTextBased()?await channel.messages.fetch(id).catch(()=>null):null;
      if (message) await message.edit({embeds:[makeGiveawayEmbed(giveaway)],components:[makeGiveawayButtons(giveaway,Boolean(giveaway.paused))]}).catch(()=>{});
      return interaction.reply({content:interaction.commandName==="giveaway-blacklist" ? "💜 "+user.username+" has been blocked from this giveaway." : "💜 "+user.username+" can enter this giveaway again.",flags:MessageFlags.Ephemeral});
    }

    if (interaction.commandName === "giveaway-stats") {
      const all = [...giveaways.values()];
      const active = all.filter(g => !g.ended);
      const ended = all.filter(g => g.ended);
      const entries = all.reduce((sum, g) => sum + (g.entries?.length || 0), 0);
      const embed = new EmbedBuilder().setColor(PURPLE).setTitle("📊 CLUTCHWARE GIVEAWAY STATISTICS")
        .addFields(
          { name: "Total giveaways", value: String(all.length), inline: true },
          { name: "Active", value: String(active.length), inline: true },
          { name: "Ended", value: String(ended.length), inline: true },
          { name: "Total entries", value: String(entries), inline: true }
        ).setTimestamp();
      return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
    }

    if (interaction.commandName === "giveaway-entries") {
      const id = interaction.options.getString("message_id", true);
      const giveaway = giveaways.get(id);
      if (!giveaway) return interaction.reply({ content: "I couldn't find a giveaway with that message ID.", flags: MessageFlags.Ephemeral });
      const entrants = giveaway.entries || [];
      const list = entrants.slice(0, 40).map((userId, index) => `**${index + 1}.** <@${userId}>`).join("\n");
      const embed = new EmbedBuilder().setColor(PURPLE).setTitle("🎟️ GIVEAWAY ENTRIES")
        .setDescription(list || "No entries yet.")
        .addFields({ name: "Total entries", value: String(entrants.length), inline: true }, { name: "Prize", value: giveaway.prize || "Unknown", inline: true })
        .setFooter({ text: entrants.length > 40 ? "Showing first 40 entrants." : "ClutchWare Giveaway Bot" }).setTimestamp();
      return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
    }
    if (interaction.commandName === "giveaway-history") {
      const recent = [...giveaways.values()].sort((a, b) => (b.endsAt || 0) - (a.endsAt || 0)).slice(0, 15);
      const description = recent.map(g => {
        const status = g.ended ? "ENDED" : "ACTIVE";
        return "**" + String(g.prize || "Unknown prize").slice(0, 100) + "** — " + status +
          " • " + (g.entries?.length || 0) + " entries • <#" + g.channelId + ">\nID: `" + g.messageId + "`";
      }).join("\n\n");
      const embed = new EmbedBuilder().setColor(PURPLE).setTitle("📚 CLUTCHWARE GIVEAWAY HISTORY")
        .setDescription(description || "No giveaways have been recorded yet.")
        .setFooter({ text: "Showing up to 15 recorded giveaways." }).setTimestamp();
      return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
    }

    if (interaction.commandName === "giveaway-winners") {
      const id = interaction.options.getString("message_id", true);
      const giveaway = giveaways.get(id);
      if (!giveaway) return interaction.reply({ content: "I couldn't find a giveaway with that message ID.", flags: MessageFlags.Ephemeral });
      if (!giveaway.ended) return interaction.reply({ content: "This giveaway has not ended yet.", flags: MessageFlags.Ephemeral });
      const winners = giveaway.winners || [];
      const embed = new EmbedBuilder().setColor(PURPLE).setTitle("🏆 GIVEAWAY WINNERS")
        .setDescription(winners.length ? winners.map((userId, i) => "**" + (i + 1) + ".** <@" + userId + ">").join("\n") : "No winners — this giveaway had no entries.")
        .addFields({ name: "Prize", value: String(giveaway.prize || "Unknown").slice(0, 1024), inline: true }, { name: "Entries", value: String(giveaway.entries?.length || 0), inline: true })
        .setTimestamp();
      return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
    }

    if (["giveaway-pause","giveaway-resume","giveaway-delete","giveaway-edit"].includes(interaction.commandName)) {
      const id = interaction.options.getString("message_id", true);
      const giveaway = giveaways.get(id);
      if (!giveaway) return interaction.reply({ content: "Giveaway not found.", flags: MessageFlags.Ephemeral });
      const channel = await client.channels.fetch(giveaway.channelId).catch(()=>null);
      const message = channel?.isTextBased() ? await channel.messages.fetch(id).catch(()=>null) : null;
      if (interaction.commandName === "giveaway-delete") {
        if (message) await message.delete().catch(()=>{});
        giveaways.delete(id); saveGiveaways();
        return interaction.reply({ content: "💜 Giveaway record and message deleted.", flags: MessageFlags.Ephemeral });
      }
      if (giveaway.ended) return interaction.reply({ content: "This giveaway has already ended.", flags: MessageFlags.Ephemeral });
      if (interaction.commandName === "giveaway-pause") {
        if (giveaway.paused) return interaction.reply({ content: "This giveaway is already paused.", flags: MessageFlags.Ephemeral });
        giveaway.paused = true; giveaway.pausedAt = Date.now();
      } else if (interaction.commandName === "giveaway-resume") {
        if (!giveaway.paused) return interaction.reply({ content: "This giveaway is not paused.", flags: MessageFlags.Ephemeral });
        giveaway.endsAt += Math.max(0, Date.now() - (giveaway.pausedAt || Date.now()));
        giveaway.paused = false; delete giveaway.pausedAt;
      } else {
        giveaway.prize = interaction.options.getString("prize", true);
      }
      saveGiveaways();
      if (message) await message.edit({ embeds:[makeGiveawayEmbed(giveaway)], components:[makeGiveawayButtons(giveaway, Boolean(giveaway.paused))] }).catch(()=>{});
      return interaction.reply({ content: interaction.commandName === "giveaway-pause" ? "⏸️ Giveaway paused; its timer is frozen." : interaction.commandName === "giveaway-resume" ? "▶️ Giveaway resumed." : "💜 Giveaway prize updated.", flags: MessageFlags.Ephemeral });
    }

    // Start giveaway
    if (interaction.commandName === "giveaway") {
      const duration = parseDuration(
        interaction.options.getString("duration")
      );
      const winnerCount = interaction.options.getInteger("winners");

      if (!duration) {
        return interaction.reply({
          content: "Use 1m, 2h or 1d. Maximum duration is 30 days.",
          flags: MessageFlags.Ephemeral
        });
      }

      await interaction.deferReply({
        flags: MessageFlags.Ephemeral
      });

      let products;

      try {
        products = await getSellAuthProducts();
      } catch (error) {
        console.error("SellAuth product error:", error);
        return interaction.editReply(
          "I couldn't load SellAuth products. Check Railway logs."
        );
      }

      if (!products.length) {
        return interaction.editReply("No SellAuth products were found.");
      }

      const menuId = `cw_product_${interaction.user.id}_${Date.now()}`;

      const menu = new StringSelectMenuBuilder()
        .setCustomId(menuId)
        .setPlaceholder("Choose a SellAuth giveaway prize")
        .addOptions(
          products.slice(0, 25).map(product => ({
            label: product.name.slice(0, 100),
            description: `SellAuth product ID: ${product.id}`.slice(0, 100),
            value: product.id
          }))
        );

      pendingGiveaways.set(menuId, {
        userId: interaction.user.id,
        channelId: interaction.channelId,
        duration,
        winnerCount,
        products
      });

      return interaction.editReply({
        content: `💜 Found ${products.length} SellAuth products. Choose your prize below.`,
        components: [new ActionRowBuilder().addComponents(menu)]
      });
    }

    // End giveaway early
    if (interaction.commandName === "end-giveaway") {
      const giveaway = giveaways.get(
        interaction.options.getString("message_id")
      );

      if (!giveaway || giveaway.ended) {
        return interaction.reply({
          content: "Active giveaway not found.",
          flags: MessageFlags.Ephemeral
        });
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await finishGiveaway(giveaway);
      return interaction.editReply("💜 Giveaway ended!");
    }

    // Reroll
    if (interaction.commandName === "reroll") {
      const giveaway = giveaways.get(
        interaction.options.getString("message_id")
      );

      if (!giveaway || !giveaway.ended) {
        return interaction.reply({
          content: "Please provide the message ID of an ended giveaway.",
          flags: MessageFlags.Ephemeral
        });
      }

      const eligible = giveaway.entries.filter(
        id => !(giveaway.winners || []).includes(id)
      );

      if (!eligible.length) {
        return interaction.reply({
          content: "There are no new eligible entrants to reroll.",
          flags: MessageFlags.Ephemeral
        });
      }

      const winner = eligible[Math.floor(Math.random() * eligible.length)];
      giveaway.winners.push(winner);
      saveGiveaways();

      return interaction.reply(
        `🎉 New winner: <@${winner}>!\nPrize: **${giveaway.prize}**`
      );
    }

    // Active giveaway list
    if (interaction.commandName === "giveaway-list") {
      const active = [...giveaways.values()].filter(
        g => !g.ended && g.endsAt > Date.now()
      );

      const description = active.length
        ? active.map(g =>
            `**${g.prize}**\n` +
            `Channel: <#${g.channelId}>\n` +
            `Entries: ${g.entries.length}\n` +
            `Ends: <t:${Math.floor(g.endsAt / 1000)}:R>\n` +
            `Message ID: \`${g.messageId}\``
          ).join("\n\n")
        : "There are no active giveaways.";

      return interaction.reply({
        embeds: [
          new EmbedBuilder()
            .setColor(PURPLE)
            .setTitle("💜 CLUTCHWARE GIVEAWAYS")
            .setDescription(description)
        ],
        flags: MessageFlags.Ephemeral
      });
    }
  } catch (error) {
    console.error("Giveaway error:", error);

    const response = {
      content: "Something went wrong. Check the Railway logs.",
      flags: MessageFlags.Ephemeral
    };

    if (interaction.deferred || interaction.replied) {
      await interaction.followUp(response).catch(() => {});
    } else {
      await interaction.reply(response).catch(() => {});
    }
  }
});

client.on("error", error => console.error("Discord client error:", error));
process.on("unhandledRejection", error => console.error("Unhandled promise rejection:", error));
client.login(process.env.TOKEN).catch(error => {
  console.error("CW Giveaway Bot login failed:", error);
  process.exit(1);
});


/* CW website bridge */
if(process.env.CW_BRIDGE_SECRET&&process.env.CW_BRIDGE_URL){
 let busy=false;
 async function cwAction(job){const {action,args}=job;if(action==="list")return [...giveaways.values()].slice(-100).map(g=>({id:g.messageId,prize:g.prize,ended:g.ended,entries:g.entries?.size??g.entries?.length??0,winners:g.winners}));if(action==="end"){const g=giveaways.get(String(args.id));if(!g||g.ended)throw Error("Active giveaway not found");const c=await client.channels.fetch(g.channelId);if(c?.guildId!==process.env.GUILD_ID)throw Error("Wrong server");await finishGiveaway(g);return {ended:true,winners:g.winners}}
 throw Error("Unsupported action");}
 async function cwHeartbeat(){if(busy)return;busy=true;try{
 const base=new URL(process.env.CW_BRIDGE_URL);if(base.protocol!=="https:")return;
 const post=(path,body)=>fetch(new URL(path,base),{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+process.env.CW_BRIDGE_SECRET},body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
 const response=await post("/api/bots/giveaway/heartbeat",{ready:client.isReady(),guild:process.env.GUILD_ID,tag:client.user?.tag||""});
 if(!response.ok){console.warn("[CW Bridge] HTTP "+response.status);return}
 const {job}=await response.json();if(job&&client.isReady()){let result,ok=true;try{result=await cwAction(job)}catch(e){ok=false;result={error:String(e.message).slice(0,300)}}if(JSON.stringify(result||null).length>60000){ok=false;result={error:"Result too large"}}await post("/api/bots/giveaway/result",{id:job.id,ok,result});}
 }catch(e){console.warn("[CW Bridge]",e.name)}finally{busy=false}}
 client.once("clientReady",cwHeartbeat);setInterval(cwHeartbeat,15000).unref();
}
