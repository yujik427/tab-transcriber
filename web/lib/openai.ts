import OpenAI from "openai";

export const TRANSCRIBE_MODEL = "gpt-4o-mini-transcribe";

export const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});
