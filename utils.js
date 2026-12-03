import { addDays, addWeeks, addMonths, addYears, parseISO, format } from 'date-fns';
import fs from 'fs';
import path from 'path';

export function getLocalFilePath(fileName) {
    const dir = './data/attachments';
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
    return path.join(dir, fileName);
}

export function deleteLocalFile(filePath) {
    if (!filePath) return;
    try {
        if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
            console.log(`File eliminato con successo: ${filePath}`);
        }
    } catch (err) {
        console.error(`Errore durante l'eliminazione del file ${filePath}:`, err);
    }
}

export function calculateNextOccurrence(currentDeadline, recurrence, includeTime = true) {
    const date = parseISO(currentDeadline.replace(' ', 'T'));
    let nextDate;

    switch (recurrence) {
        case 'daily': nextDate = addDays(date, 1); break;
        case 'weekly': nextDate = addWeeks(date, 1); break;
        case 'monthly': nextDate = addMonths(date, 1); break;
        case 'yearly': nextDate = addYears(date, 1); break;
        default: return currentDeadline;
    }
	
	return includeTime 
        ? format(nextDate, 'yyyy-MM-dd HH:mm:ss')
        : format(nextDate, 'yyyy-MM-dd');
}

/*
 * Calcola la prossima scadenza di una nota ricorrente.
 *
 * - Avanza SEMPRE di almeno un periodo rispetto alla scadenza attuale.
 * - Se la scadenza risultante e' ancora nel passato (attivita' saltata per piu'
 *   cicli), continua ad avanzare finche' non supera "now": cosi' marcare come
 *   fatta una nota in ritardo di 3 giorni non genera 3 notifiche arretrate.
 * - Se la data di fine ricorrenza (recurrenceEnd, 'YYYY-MM-DD', inclusa) viene
 *   superata, ritorna null: la serie e' conclusa.
 */
export function calculateNextDeadline(currentDeadline, recurrence, recurrenceEnd = null, now = formatIsoNow()) {
    let next = calculateNextOccurrence(currentDeadline, recurrence);
    if (next === currentDeadline) return null; // ricorrenza non riconosciuta

    // Sicurezza: massimo 5000 iterazioni per evitare loop infiniti
    for (let i = 0; i < 5000 && next <= now; i++) {
        next = calculateNextOccurrence(next, recurrence);
    }

    if (recurrenceEnd && next.slice(0, 10) > recurrenceEnd.slice(0, 10)) return null;
    return next;
}

export function formatIsoNow(includeTime = true) {
    const now = new Date();
    const parts = new Intl.DateTimeFormat('it-IT', {
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
        timeZone: 'Europe/Rome',
        hour12: false
    }).formatToParts(now);

    const d = {};
    parts.forEach(({ type, value }) => d[type] = value);

    const hour = d.hour === '24' ? '00' : d.hour;
    const dateStr = `${d.year}-${d.month}-${d.day}`;

    return includeTime 
        ? `${dateStr} ${hour}:${d.minute}:${d.second}` 
        : dateStr;
}

// Esegue l'escaping dei caratteri speciali della sintassi Markdown "legacy" di Telegram
// (quella usata con parse_mode: 'Markdown'), per evitare che testo dinamico (es. il
// contenuto di una nota scritto dall'utente) rompa la formattazione o causi un errore
// nell'invio del messaggio se contiene caratteri come _ * ` [
export function escapeMarkdown(text) {
    if (typeof text !== 'string') return text;
    return text.replace(/([_*`[])/g, '\\$1');
}

export function formatNoteForReply(note, isList = false, isNotification = false) {
    const date = note.deadline ? new Date(note.deadline) : null;
    let message = '';
    
    const recurrenceText = {
        'daily': '(Ogni giorno)',
        'weekly': '(Ogni settimana)',
        'monthly': '(Ogni mese)',
        'yearly': '(Ogni anno)'
    };

    if (isNotification) {
        message += `⏰ *Ehi! Sembra che questo promemoria sia scaduto o stia per scadere*:\n\n`;
    } else if (!isList) {
        message += `✅ *Perfetto, ho memorizzato tutto!* \n\n`;
    }
    
    let statusText = note.status === 'notified' ? ' (già notificato)' : '';
    const safeTask = escapeMarkdown(note.task);
    let actionVerb = note.status === 'notified' && !isNotification ? safeTask : `*${safeTask}*`;
    
    message += `${actionVerb}${statusText}. `;

	if (date) {
        const deadlineFormatted = format(date, 'dd/MM/yyyy HH:mm');
        if (note.status === 'notified') {
             message += `⏳ (Era il: ${deadlineFormatted})`;
        } else {
             message += `📅 Scadenza: ${deadlineFormatted}`;
        }
    }
    
    if (note.recurrence && recurrenceText[note.recurrence]) {
        message += ` 🔄 Ricorrenza: ${recurrenceText[note.recurrence]}`;
        if (note.recurrenceEnd) {
            message += ` fino al ${format(new Date(note.recurrenceEnd), 'dd/MM/yyyy')}`;
        }
    }

    const keyboardRows = [];

    if (note.localPath) {
        keyboardRows.push([
            { text: '📁 Vedi Allegato', callback_data: `VIEWFILE_NOTE_${note.id}` }
        ]);
    }

    keyboardRows.push([
        { text: '✔️ Fatto', callback_data: `DONE_NOTE_${note.id}` },
        { text: '🗑️ Cancella', callback_data: `DELETE_NOTE_${note.id}` }
    ]);

    const keyboard = { inline_keyboard: keyboardRows };
    
    return { text: message, markup: keyboard };
}