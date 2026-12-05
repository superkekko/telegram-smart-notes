import { GoogleGenAI } from "@google/genai";
import 'dotenv/config';
import { TIMEZONE } from './i18n.js';

// Inizializza l'API con la chiave dal file .env
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const MAX_RETRIES = 3; 

// SCHEMA DI CLASSIFICAZIONE
const classificationSchema = {
    type: "OBJECT",
    properties: {
        task: {
            type: "STRING",
            description: "The core text of the note or task to perform, without the deadline information."
        },
        deadline: {
            type: "STRING",
            description: "The deadline in YYYY-MM-DD HH:MM:SS format. If no deadline is specified, leave empty."
        },
        recurrence: { 
            type: "STRING", 
            enum: ["daily", "weekly", "monthly", "yearly", null],
            description: "Frequency of the activity if it repeats (e.g. every day, every week)."
        },
        recurrenceEnd: {
            type: "STRING",
            description: "End date of the recurrence in YYYY-MM-DD format (last day included). Only if the user gives an end (e.g. 'until January 31st', 'for 2 weeks', 'until Easter'). Otherwise leave empty."
        }
    },
    required: ["task"]
};

// Classifica il testo della nota usando il modello Gemini.
export async function classifyInput(text) {
    const now = new Date().toLocaleString('en-GB', {
        timeZone: TIMEZONE, weekday: 'long', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hour12: false
    });

    const systemPrompt = `
        You are a personal assistant. Analyze the given text and extract the reminder details.
        CURRENT DATE AND TIME (timezone ${TIMEZONE}): ${now}

        Extraction rules:
        1. Extract the main action or task into 'task', written in the same language as the user's note.
        2. 'deadline' must use the format YYYY-MM-DD HH:MM:SS, in the ${TIMEZONE} timezone. If there is no explicit deadline, leave it empty. If only a date is given (e.g. "tomorrow"), use 09:00:00 as the default time.
        3. If the user indicates a repetition (e.g. 'every day', 'every Tuesday', 'every month'), set the recurrence to 'daily', 'weekly', 'monthly' or 'yearly'. The 'deadline' must be the first day on which the activity has to be done.
        4. If the recurrence has an end (e.g. 'until January 31st', 'for the next 3 weeks', 'until the end of the year'), compute it relative to the current date and put it in 'recurrenceEnd' using the format YYYY-MM-DD (last day included). If there is no end, or no recurrence, leave 'recurrenceEnd' empty.`;

    const prompt = `Classify the following note as JSON:\n\n"${text}"`;
    
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
        try {
            const response = await ai.models.generateContent({
                model: 'gemini-2.5-flash',
                contents: [{ role: 'user', parts: [{ text: prompt }] }],
                config: {
                    systemInstruction: systemPrompt,
                    responseMimeType: 'application/json',
                    responseSchema: classificationSchema,
                },
            });

            // Se la risposta è valida, ritorna il JSON
            const jsonResponse = response.text.trim();
            return JSON.parse(jsonResponse);

        } catch (error) {
            console.error(`[API Error - Attempt ${attempt}/${MAX_RETRIES}]:`, error.message);
            
            // Controlla se l'errore è ritentabile
            const isRetryableError = error.message.includes('503') || error.message.includes('overloaded') || attempt < MAX_RETRIES;

            if (attempt < MAX_RETRIES && isRetryableError) {
                // Backoff Esponenziale: 2s, 4s
                const delayMs = Math.pow(2, attempt) * 1000;
                console.log(`Retrying in ${delayMs / 1000} seconds...`);
                await new Promise(resolve => setTimeout(resolve, delayMs));
            } else {
                // CLASSIFICAZIONE DI DEFAULT (FALLBACK) DOPO L'ULTIMO TENTATIVO FALLITO
                console.warn(`AI classification failed after ${attempt} attempts.`);
                
                return {
                    task: text,     
                    deadline: null, 
                    recurrence: null,
                    recurrenceEnd: null
                };
            }
        }
    }
}