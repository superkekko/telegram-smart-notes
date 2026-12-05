import { startScheduler } from './scheduler-service.js';
import {
    saveNote,
    getNotes,
    completeNote,
    getNoteById,
    initializeDb,
    deleteNote,
    getSystemStats,
    isUserInDb,
    addAuthorizedUser,
    saveAuthCode
} from './db-service.js';
import { classifyInput } from './nlp-service.js';
import { formatNoteForReply, escapeMarkdown } from './utils.js';
import { t, formatDeadline } from './i18n.js';
import 'dotenv/config';
import TelegramBot from 'node-telegram-bot-api';
import fs from 'fs';
import path from 'path';
import { startWebServer } from './web-server.js';

const TELEGRAM_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
let bot;
const POLLING_RESTART_DELAY = 10000;

export const MASTER_ADMINS = process.env.AUTHORIZED_CHAT_IDS
    ? process.env.AUTHORIZED_CHAT_IDS.split(',').map(id => id.trim())
    : [];

const isAuthorized = async (chatId) => {
    const idStr = String(chatId);
    if (MASTER_ADMINS.includes(idStr)) return true;
    const user = await isUserInDb(idStr);
    return !!user;
};

async function sendNotesList(notes, chatId) {
    if (notes.length === 0) {
        await bot.sendMessage(chatId, t('bot.list.empty'));
        return;
    }

    for (const note of notes) {
        const { text: message, markup: keyboard } = formatNoteForReply(note, true);
        await new Promise(resolve => setTimeout(resolve, 100));

        await bot.sendMessage(chatId, message, {
            parse_mode: 'Markdown',
            reply_markup: keyboard
        });
    }
}

async function processAndSaveInput(chatId, classification, fileId = null, localPath = null) {
    const noteId = await saveNote(chatId, classification, { fileId, localPath });
    const savedNote = await getNoteById(noteId, chatId);
    const { text: replyText, markup: replyMarkup } = formatNoteForReply(savedNote, false, false);

    await bot.sendMessage(chatId, replyText, {
        parse_mode: 'Markdown',
        reply_markup: replyMarkup
    });
}

async function setBotCommands(bot) {
    const commands = [
        { command: 'list', description: t('bot.cmd.list') },
        { command: 'help', description: t('bot.cmd.help') },
        { command: 'login', description: t('bot.cmd.login') }
    ];

    try {
        await bot.setMyCommands(commands);
        console.log("✅ Bot commands registered on Telegram.");
    } catch (error) {
        console.error("❌ Error while registering the commands:", error);
    }
}

function setupBotListeners() {
    bot.onText(/\/start/, async (msg) => {
        const chatId = msg.chat.id;
        if (!(await isAuthorized(chatId))) {
            return bot.sendMessage(chatId, t('bot.unauthorized'));
        }

        const welcomeMessage = t('bot.welcome');

        await bot.sendMessage(chatId, welcomeMessage, { parse_mode: 'Markdown' });
    });

    bot.onText(/\/login/, async (msg) => {
        const chatId = msg.chat.id;
        if (!(await isAuthorized(chatId))) return;

        const code = Math.floor(100000 + Math.random() * 900000).toString();
        await saveAuthCode(String(chatId), code);

        const baseUrl = process.env.DASHBOARD_URL || 'http://localhost:3000';
        const loginUrl = `${baseUrl}?chatId=${chatId}`;

        await bot.sendMessage(chatId, t('bot.login', { code, url: loginUrl }), { parse_mode: 'Markdown' });
    });

    bot.onText(/\/authorize (\d+)(?:\s+(.+))?/, async (msg, match) => {
        const senderId = String(msg.chat.id);
        if (!MASTER_ADMINS.includes(senderId)) {
            return bot.sendMessage(senderId, t('bot.adminOnly'));
        }

        const targetId = match[1];
        const manualName = match[2];

        try {
            let name = t('bot.authorize.defaultName');
            let username = "N/A";

            if (manualName) {
                name = manualName;
            } else {
                try {
                    const chat = await bot.getChat(targetId);
                    name = chat.first_name || t('bot.authorize.defaultName');
                    username = chat.username ? `@${chat.username}` : "N/A";
                } catch (e) {
                    console.log("⚠️ getChat failed, using the default name.");
                    name = t('bot.authorize.unknownName');
                }
            }

            await addAuthorizedUser(targetId, name, username !== "N/A" ? username : null);

            await bot.sendMessage(senderId,
                t('bot.authorize.ok', { name: escapeMarkdown(name), id: targetId }),
                { parse_mode: 'Markdown' }
            );
        } catch (error) {
            console.error("Error while authorizing the user:", error);
            bot.sendMessage(senderId, t('bot.authorize.error'));
        }
    });

    bot.onText(/\/stats/, async (msg) => {
        const chatId = msg.chat.id;
        if (!MASTER_ADMINS.includes(String(chatId))) {
            return bot.sendMessage(chatId, t('bot.adminOnly'));
        }

        const dbStats = await getSystemStats();

        const statusMessage = t('bot.stats', { dbSize: dbStats.dbSize, notes: dbStats.notes, users: dbStats.users });

        await bot.sendMessage(chatId, statusMessage, { parse_mode: 'Markdown' });
    });

    bot.onText(/\/help/, async (msg) => {
        const chatId = msg.chat.id;
        if (!(await isAuthorized(chatId))) return;

        const helpMessage = t('bot.help');

        await bot.sendMessage(chatId, helpMessage, { parse_mode: 'Markdown' });
    });

    bot.onText(/\/list/, async (msg) => {
        const chatId = msg.chat.id;
        if (!(await isAuthorized(chatId))) return;

        const activeNotes = await getNotes(chatId, ['active', 'notified']);
        await sendNotesList(activeNotes, chatId);
    });

    bot.on('callback_query', async (callbackQuery) => {
        const action = callbackQuery.data;
        const msg = callbackQuery.message;
        const chatId = msg.chat.id;
        if (!(await isAuthorized(chatId))) return;

        // Pattern semplificato per sole note
        const match = action.match(/^(DONE_NOTE|DELETE_NOTE|VIEWFILE_NOTE)_(\d+)$/);
        if (!match) return;

        const operation = match[1];
        const inputId = parseInt(match[2]);

        try {
            if (operation === 'DONE_NOTE') {
                const success = await completeNote(inputId, chatId);
                if (success && success.ended) {
                    await bot.editMessageText(t('bot.done.ended'), {
                        chat_id: chatId,
                        message_id: msg.message_id,
                        parse_mode: 'Markdown'
                    });
                } else if (success && success.recurring) {
                    await bot.editMessageText(t('bot.done.renewed', { date: formatDeadline(success.nextDeadline) }), {
                        chat_id: chatId,
                        message_id: msg.message_id,
                        parse_mode: 'Markdown'
                    });
                } else if (success) {
                    await bot.editMessageText(t('bot.done.completed'), {
                        chat_id: chatId,
                        message_id: msg.message_id,
                        parse_mode: 'Markdown'
                    });
                } else {
                    await bot.editMessageText(t('bot.done.unchanged'), {
                        chat_id: chatId,
                        message_id: msg.message_id,
                        parse_mode: 'Markdown'
                    });
                }
            } else if (operation === 'DELETE_NOTE') {
                const success = await deleteNote(inputId, chatId);
                if (success) {
                    await bot.editMessageText(t('bot.deleted'), {
                        chat_id: chatId,
                        message_id: msg.message_id,
                        parse_mode: 'Markdown'
                    });
                } else {
                    await bot.editMessageText(t('bot.deleteNotFound'), {
                        chat_id: chatId,
                        message_id: msg.message_id,
                        parse_mode: 'Markdown'
                    });
                }
            } else if (operation === 'VIEWFILE_NOTE') {
                const note = await getNoteById(inputId, chatId);

                if (note && note.localPath) {
                    const absolutePath = path.resolve(note.localPath);
                    if (fs.existsSync(absolutePath)) {
                        try {
                            await bot.sendChatAction(chatId, 'upload_document');
                            await bot.sendDocument(chatId, fs.createReadStream(absolutePath), {
                                caption: t('bot.attachmentCaption', { task: note.task })
                            });
                            await bot.answerCallbackQuery(callbackQuery.id);
                        } catch (err) {
                            console.error("❌ Error while sending the file:", err);
                            await bot.answerCallbackQuery(callbackQuery.id, { text: t('bot.fileError') });
                        }
                    } else {
                        await bot.answerCallbackQuery(callbackQuery.id, { text: t('bot.fileMissing') });
                    }
                }
            }
        } catch (error) {
            console.error(`❌ ERROR while handling callback ${action}:`, error);
            await bot.answerCallbackQuery(callbackQuery.id, { text: t('bot.genericError') });
        }
    });

    bot.on('message', async (msg) => {
        const chatId = msg.chat.id;
        if (!(await isAuthorized(chatId))) return;
        if (msg.text?.startsWith('/')) return;
        const textToClassify = msg.text || msg.caption || "";

        let fileId = null;
        let localPath = null;

        if (msg.photo || msg.document) {
            fileId = msg.photo ? msg.photo[msg.photo.length - 1].file_id : msg.document.file_id;
            try {
                const downloadPath = await bot.downloadFile(fileId, './data/attachments');
                localPath = downloadPath;
            } catch (err) {
                console.error("❌ Error while downloading the file:", err);
            }
        }

        if (!textToClassify && !fileId) return;
        let classification = null;

        try {
            await bot.sendChatAction(chatId, 'typing');
            classification = await classifyInput(textToClassify || t('bot.attachmentOnlyNote'));
            await processAndSaveInput(chatId, classification, fileId, localPath);
        } catch (error) {
            console.error('❌ ERROR during automatic classification/saving:', error);
            await bot.sendMessage(chatId, t('bot.classifyError'));
        }
    });
}

function startBotPolling() {
    if (bot) {
        try { bot.stopPolling(); } catch (e) { console.warn('⚠️ Error while stopping polling:', e.message); }
    }

    bot = new TelegramBot(TELEGRAM_TOKEN, { polling: true });
    setBotCommands(bot);
    setupBotListeners();

    bot.on('polling_error', (error) => {
        if (error.code === 'EFATAL' && error.message.includes('401')) {
            console.error('❌ [FATAL POLLING ERROR] Telegram token invalid or expired.');
            return;
        }

        bot.stopPolling()
           .then(() => {
               setTimeout(startBotPolling, POLLING_RESTART_DELAY);
           })
           .catch(err => {
               setTimeout(startBotPolling, POLLING_RESTART_DELAY);
           });
    });
}

export async function startSystem() {
    try {
        console.log("⌛ Smart Assistant starting...");
        await initializeDb();
        console.log("✅ SQLite database initialized.");
        startBotPolling();
        startScheduler(() => bot);
        startWebServer();
        console.log('✅ Polling, scheduler and web dashboard running!');
    } catch (err) {
        console.error("❌ FATAL ERROR: unable to start the system:", err);
        process.exit(1);
    }
}

startSystem();
