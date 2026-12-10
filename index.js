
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
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000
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
    throw new Error("SELLAUTH_API_KEY or SELLAUTH_SHOP_ID is missing.");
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
    const errorText = await response.text();
    throw new Error(`SellAuth API returned ${response.status}: ${errorText.slice(0, 400)}`);
  }

  const result = await response.json();

  const products = Array.isArray(result)
    ? result
    : result.products || result.data || result.items || [];

  if (!Array.isArray(products)) {
    throw new Error("SellAuth returned an unexpected product list.");
  }

  return products
    .filter(product => product && product.id != null)
    .map(product => ({
      id: String(product.id),
      name: String(product.name || product.title || `Product ${product.id}`),
      url: product.url || product.product_url || product.link || STORE_URL,
      image:
        product.image_url ||
        product.image ||
        product.meta_image_url ||
        product.images?.[0]?.url ||
        null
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
        : `**Ends:** <t:${Math.floor(giveaway.endsAt / 1000)}:R>`) +
      `\n\nClick below to enter for free!\n\n[Visit ClutchWare Store](${giveaway.productUrl || STORE_URL})`
    )
    .setFooter({ text: "CLUTCHWARE • Good luck!" })
    .setTimestamp();

  if (giveaway.image) {
    embed.setThumbnail(giveaway.image);
  }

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
    if (winners.length) {
      await channel.send(
        `🎉 Congratulations ${winners.map(id => `<@${id}>`).join(", ")}!\n` +
        `You won **${giveaway.prize}** from ClutchWare!`
      ).catch(console.error);
    } else {
      await channel.send(
        `The giveaway for **${giveaway.prize}** ended with no entries.`
      ).catch(console.error);
    }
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
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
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
    if (!giveaway.ended && giveaway.endsAt <= Date.now()) {
      await finishGiveaway(giveaway);
    }
  }

  setInterval(async () => {
    for (const giveaway of giveaways.values()) {
      if (!giveaway.ended && giveaway.endsAt <= Date.now()) {
        await finishGiveaway(giveaway);
      }
    }
  }, 5000);
});

client.on("interactionCreate", async interaction => {
  try {
    if (
      interaction.isStringSelectMenu() &&
      interaction.customId.startsWith("cw_product_")
    ) {
      const pending = pendingGiveaways.get(interaction.customId);

      if (!pending || pending.userId !== interaction.user.id) {
        return interaction.reply({
          content: "This product selection has expired. Run /giveaway again.",
          flags: MessageFlags.Ephemeral
        });
      }

      const product = pending.products.find(
        item => item.id === interaction.values[0]
      );

      if (!product) {
        return interaction.reply({
          content: "I couldn't find that SellAuth product.",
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

      // Send the initial message, then add the button with its real message ID.
      const message = await interaction.channel.send({
        embeds: [makeGiveawayEmbed(giveaway)],
        components: []
      });

      giveaway.messageId = message.id;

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

    if (
      interaction.isButton() &&
      interaction.customId.startsWith("cw_enter_")
    ) {
      const messageId = interaction.customId.replace("cw_enter_", "");
      const giveaway = giveaways.get(messageId);

      if (!giveaway || giveaway.ended) {
        return interaction.reply({
          content: "This giveaway has ended or could not be found.",
          flags: MessageFlags.Ephemeral
        });
      }

      if (giveaway.endsAt <= Date.now()) {
        await finishGiveaway(giveaway);

        return interaction.reply({
          content: "This giveaway has ended.",
          flags: MessageFlags.Ephemeral
        });
      }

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

    if (interaction.commandName === "giveaway") {
      const durationText = interaction.options.getString("duration");
      const winnerCount = interaction.options.getInteger("winners");
      const duration = parseDuration(durationText);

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
          "I couldn't load your SellAuth products. Check your API key, Shop ID and Railway logs."
        );
      }

      if (!products.length) {
        return interaction.editReply("No SellAuth products were found in your shop.");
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
        content: `💜 Found **${products.length}** SellAuth products. Choose your giveaway prize below.`,
        components: [new ActionRowBuilder().addComponents(menu)]
      });
    }

    if (interaction.commandName === "end-giveaway") {
      const id = interaction.options.getString("message_id");
      const giveaway = giveaways.get(id);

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

    if (interaction.commandName === "reroll") {
      const id = interaction.options.getString("message_id");
      const giveaway = giveaways.get(id);

      if (!giveaway || !giveaway.ended) {
        return interaction.reply({
          content: "Please provide the message ID of an ended giveaway.",
          flags: MessageFlags.Ephemeral
        });
      }

      const previousWinners = giveaway.winners || [];
      const eligible = giveaway.entries.filter(
        userId => !previousWinners.includes(userId)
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

    if (interaction.commandName === "giveaway-list") {
      const active = [...giveaways.values()].filter(
        giveaway => !giveaway.ended && giveaway.endsAt > Date.now()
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
      content: "Something went wrong. Please check the Railway logs.",
      flags: MessageFlags.Ephemeral
    };

    if (interaction.deferred || interaction.replied) {
      await interaction.followUp(response).catch(() => {});
    } else {
      await interaction.reply(response).catch(() => {});
    }
  }
});

client.login(process.env.TOKEN);
