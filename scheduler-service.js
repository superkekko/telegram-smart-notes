import cron from 'node-cron';
import fs from 'fs';
import path from 'path';
import {
    getExpiredNotes,
    markNoteAsNotified,
    getNoteById,
    getUncompletedExpiredNotes
} from './db-service.js';
import { formatNoteForReply } from './utils.js';
import { t, TIMEZONE } from './i18n.js';

// Gli orari dei cron sono interpretati nel fuso configurato con TZ (gestisce ora legale/solare),
// indipendentemente dal fuso del container.
export function startScheduler(getBot) {

    /*
     * Esecuzione notifiche (ogni 5 minuti)
     */
    cron.schedule('*/5 * * * *', async () => {
        const bot = getBot();
        if (!bot) return;

        try {
            const expiredNotes = await getExpiredNotes();
            if (expiredNotes.length === 0) return;

            for (const simpleNote of expiredNotes) {
                const fullNote = await getNoteById(simpleNote.id, simpleNote.chatId);

                if (!fullNote) {
                    console.warn(`Scheduler: note ID #${simpleNote.id} not found, skipped.`);
                    continue;
                }

                if (fullNote.localPath) {
                    try {
                        const absolutePath = path.resolve(fullNote.localPath);
                        if (fs.existsSync(absolutePath)) {
                            await bot.sendDocument(fullNote.chatId, absolutePath, {
                                caption: t('bot.attachmentCaption', { task: fullNote.task })
                            });
                        }
                    } catch (err) {
                        console.error(`Error while sending local file for note ${fullNote.id}:`, err);
                    }
                }

                const { text: message, markup: keyboard } = formatNoteForReply(fullNote, false, true);

                await bot.sendMessage(fullNote.chatId, message, {
                    parse_mode: 'Markdown',
                    reply_markup: keyboard
                });

                await markNoteAsNotified(fullNote.id);
                console.log(`Scheduler: time-based notification sent for ID #${fullNote.id} to chat ${fullNote.chatId}`);
            }
        } catch (error) {
            console.error('ERROR in scheduler (time-based):', error);
        }
    }, { timezone: TIMEZONE });

    /*
     * Riepilogo Quotidiano Note Scadute (Ogni giorno alle 09:00)
     */
    cron.schedule('0 9 * * *', async () => {
        const bot = getBot();
        if (!bot) return;

        try {
            const uncompletedExpiredNotes = await getUncompletedExpiredNotes();
            if (uncompletedExpiredNotes.length === 0) return;

            const notesByChat = {};
            uncompletedExpiredNotes.forEach(note => {
                const chatId = String(note.chatId);
                if (!notesByChat[chatId]) {
                    notesByChat[chatId] = [];
                }
                notesByChat[chatId].push(note);
            });

            const chatIdsToNotify = Object.keys(notesByChat);

            for (const chatId of chatIdsToNotify) {
                const notes = notesByChat[chatId];

                await bot.sendMessage(chatId, t('scheduler.summary', { count: notes.length }), { parse_mode: 'Markdown' });

                for (const note of notes) {
                    const { text: message, markup: keyboard } = formatNoteForReply(note, true, false);
                    await new Promise(resolve => setTimeout(resolve, 100));

                    await bot.sendMessage(chatId, message, {
                        parse_mode: 'Markdown',
                        reply_markup: keyboard
                    });
                }
                console.log(`Scheduler: overdue summary sent to chat ${chatId} with ${notes.length} notes.`);
            }
        } catch (error) {
            console.error('ERROR in scheduler (overdue summary):', error);
        }
    }, { timezone: TIMEZONE });
}
